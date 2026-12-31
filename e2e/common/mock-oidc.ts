import { Events, OAuth2Server } from 'oauth2-mock-server'
import { extractCookiePair } from 'utils/netx'

// Constants -------------------------------------------------------------------
const DEFAULT_IDENTITY: MockOidcIdentity = {
  email: 'tester@example.com',
  emailVerified: true,
  name: 'Tester',
  sub: 'sub-tester@example.com',
}

// Types -----------------------------------------------------------------------
/** Identity claims embedded into a mock OIDC ID token. */
export type MockOidcIdentity = {
  readonly email: string
  readonly emailVerified?: boolean
  readonly name: string
  readonly sub: string
}

/** Running in-process mock OIDC identity provider backed by `oauth2-mock-server`. */
export type MockOidcServer = {
  readonly issuerUrl: string
  /** Set the identity claims emitted for subsequent `/authorize` and `/token` exchanges. */
  setNextIdentity: (identity: MockOidcIdentity) => void
  stop: () => Promise<void>
}

// API -------------------------------------------------------------------------
/** Start a loopback RS256 OIDC discovery, JWKS, authorize, and PKCE token server via `oauth2-mock-server`. */
export async function startMockOidcServer(
  audience = 'difflab-web',
  initialIdentity: MockOidcIdentity = DEFAULT_IDENTITY,
): Promise<MockOidcServer> {
  const server = new OAuth2Server()
  await server.issuer.keys.generate('RS256')

  let nextIdentity: MockOidcIdentity = initialIdentity
  let lastIdentity: MockOidcIdentity = initialIdentity
  const codeIdentities = new Map<string, MockOidcIdentity>()

  server.service.on(Events.BeforeAuthorizeRedirect, (authorizeRedirectUri) => {
    const code = authorizeRedirectUri.url.searchParams.get('code')
    if (code) {
      codeIdentities.set(code, nextIdentity)
      lastIdentity = nextIdentity
    }
  })

  server.service.on(Events.BeforeTokenSigning, (token, req) => {
    const code = req.body.code
    const identity = (code ? codeIdentities.get(code) : undefined) ?? nextIdentity
    token.payload.sub = identity.sub
    token.payload.email = identity.email
    token.payload.email_verified = identity.emailVerified ?? true
    token.payload.name = identity.name
    token.payload.aud = audience
  })

  server.service.on(Events.BeforeResponse, (_res, req) => {
    if (req.body.code) {
      codeIdentities.delete(req.body.code)
    }
  })

  server.service.on(Events.BeforeUserinfo, (userInfoResponse) => {
    userInfoResponse.body = {
      sub: lastIdentity.sub,
      email: lastIdentity.email,
      email_verified: lastIdentity.emailVerified ?? true,
      name: lastIdentity.name,
    }
  })

  await server.start(0, '127.0.0.1')
  const issuerUrl = server.issuer.url
  if (!issuerUrl) {
    throw new Error('oauth2-mock-server started without an issuer URL.')
  }

  return {
    issuerUrl,
    setNextIdentity(identity) {
      nextIdentity = identity
    },
    stop: async () => {
      await server.stop()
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
  const txCookies = startRes.headers.getSetCookie().map(extractCookiePair).join('; ')

  idp.setNextIdentity(identity)
  const authorizeRes = await fetch(startPayload.url, { redirect: 'manual' })
  const callbackLocation = authorizeRes.headers.get('location')
  if (authorizeRes.status !== 302 || !callbackLocation) {
    throw new Error(
      `Mock OIDC /authorize redirect failed (${authorizeRes.status}): ${await authorizeRes.text()}`,
    )
  }

  const cbRes = await fetch(callbackLocation, {
    redirect: 'manual',
    headers: { cookie: txCookies },
  })
  if (cbRes.status !== 302) {
    throw new Error(`OIDC callback failed (${cbRes.status}): ${await cbRes.text()}`)
  }
  return cbRes.headers.getSetCookie().map(extractCookiePair).join('; ')
}
