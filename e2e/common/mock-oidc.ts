import { createHash } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { extractCookiePair } from 'utils/netx'

// Types -----------------------------------------------------------------------
/** Identity claims embedded into a mock OIDC ID token. */
export type MockOidcIdentity = {
  readonly email: string
  readonly name: string
  readonly sub: string
}

/** Running in-process mock OIDC identity provider for outside-in E2E tests. */
export type MockOidcServer = {
  readonly issuerUrl: string
  issueCode: (entry: MockOidcIdentity & { nonce: string; codeChallenge: string }) => string
  stop: () => void
}

// API -------------------------------------------------------------------------
/** Start a real loopback RS256 OIDC discovery + JWKS + PKCE token server. */
export async function startMockOidcServer(audience = 'difflab-web'): Promise<MockOidcServer> {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = await exportJWK(publicKey)
  jwk.kid = 'e2e-key-1'
  jwk.alg = 'RS256'
  jwk.use = 'sig'

  const issuedCodes = new Map<
    string,
    { nonce: string; codeChallenge: string; email: string; name: string; sub: string }
  >()

  let issuerUrl = ''
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === '/.well-known/openid-configuration') {
        return Response.json({
          issuer: issuerUrl,
          authorization_endpoint: `${issuerUrl}/authorize`,
          token_endpoint: `${issuerUrl}/token`,
          jwks_uri: `${issuerUrl}/jwks`,
          end_session_endpoint: `${issuerUrl}/logout`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
        })
      }
      if (url.pathname === '/jwks') {
        return Response.json({ keys: [jwk] })
      }
      if (url.pathname === '/authorize' && req.method === 'GET') {
        const redirectUri = url.searchParams.get('redirect_uri') ?? ''
        const state = url.searchParams.get('state') ?? ''
        const nonce = url.searchParams.get('nonce') ?? ''
        const codeChallenge = url.searchParams.get('code_challenge') ?? ''
        return new Response(renderAuthorizeHtml({ redirectUri, state, nonce, codeChallenge }), {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }
      if (url.pathname === '/authorize' && req.method === 'POST') {
        const form = new URLSearchParams(await req.text())
        const redirectUri = form.get('redirect_uri') ?? ''
        const state = form.get('state') ?? ''
        const nonce = form.get('nonce') ?? ''
        const codeChallenge = form.get('code_challenge') ?? ''
        const email = form.get('email')?.trim() || 'tester@example.com'
        const name = form.get('name')?.trim() || email.split('@')[0] || 'Tester'
        const sub = form.get('sub')?.trim() || `sub-${email}`
        const code = `code-${crypto.randomUUID()}`
        issuedCodes.set(code, { nonce, codeChallenge, email, name, sub })
        const callback = new URL(redirectUri)
        callback.searchParams.set('code', code)
        if (state) callback.searchParams.set('state', state)
        return Response.redirect(callback.toString(), 302)
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        const body = new URLSearchParams(await req.text())
        const code = body.get('code') ?? ''
        const verifier = body.get('code_verifier') ?? ''
        const record = issuedCodes.get(code)
        if (!record) return Response.json({ error: 'invalid_grant' }, { status: 400 })
        const computedChallenge = createHash('sha256').update(verifier).digest('base64url')
        if (computedChallenge !== record.codeChallenge) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        }
        issuedCodes.delete(code)
        const idToken = await new SignJWT({
          sub: record.sub,
          email: record.email,
          name: record.name,
          nonce: record.nonce,
        })
          .setProtectedHeader({ alg: 'RS256', kid: 'e2e-key-1' })
          .setIssuer(issuerUrl)
          .setAudience(audience)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey)
        return Response.json({
          access_token: 'mock-access-token',
          token_type: 'Bearer',
          id_token: idToken,
          expires_in: 300,
        })
      }
      return new Response('Not found', { status: 404 })
    },
  })
  issuerUrl = `http://127.0.0.1:${server.port}`

  return {
    issuerUrl,
    issueCode(entry) {
      const code = `code-${crypto.randomUUID()}`
      issuedCodes.set(code, entry)
      return code
    },
    stop() {
      server.stop(true)
    },
  }
}

/** Complete a real Better Auth OIDC PKCE sign-in and return the browser `Cookie` header string. */
export async function signInWithMockOidc(
  apiUrl: string,
  idp: MockOidcServer,
  identity: MockOidcIdentity,
): Promise<string> {
  const startRes = await fetch(`${apiUrl}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: apiUrl,
    },
    body: JSON.stringify({ provider: 'oidc', callbackURL: '/', disableRedirect: true }),
  })
  if (startRes.status !== 200) {
    throw new Error(`OIDC sign-in start failed (${startRes.status}): ${await startRes.text()}`)
  }
  const startPayload = (await startRes.json()) as { url: string }
  const authorizeUrl = new URL(startPayload.url)
  const txCookies = startRes.headers.getSetCookie().map(extractCookiePair).join('; ')

  const code = idp.issueCode({
    nonce: authorizeUrl.searchParams.get('nonce')!,
    codeChallenge: authorizeUrl.searchParams.get('code_challenge')!,
    ...identity,
  })
  const oidcCallback = new URL(`${apiUrl}/api/auth/callback/oidc`)
  oidcCallback.searchParams.set('code', code)
  oidcCallback.searchParams.set('state', authorizeUrl.searchParams.get('state')!)

  const cbRes = await fetch(oidcCallback, {
    redirect: 'manual',
    headers: { cookie: txCookies },
  })
  if (cbRes.status !== 302) {
    throw new Error(`OIDC callback failed (${cbRes.status}): ${await cbRes.text()}`)
  }
  return cbRes.headers.getSetCookie().map(extractCookiePair).join('; ')
}

// Helpers ---------------------------------------------------------------------
function renderAuthorizeHtml(params: {
  readonly redirectUri: string
  readonly state: string
  readonly nonce: string
  readonly codeChallenge: string
}): string {
  const esc = (v: string) =>
    v.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  return `<!doctype html>
<html lang="en">
  <body>
    <h1>Mock OIDC Sign In</h1>
    <form method="POST" action="/authorize">
      <input type="hidden" name="redirect_uri" value="${esc(params.redirectUri)}" />
      <input type="hidden" name="state" value="${esc(params.state)}" />
      <input type="hidden" name="nonce" value="${esc(params.nonce)}" />
      <input type="hidden" name="code_challenge" value="${esc(params.codeChallenge)}" />
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required />
      <label for="name">Name</label>
      <input id="name" name="name" type="text" />
      <button type="submit">Sign in</button>
    </form>
  </body>
</html>`
}
