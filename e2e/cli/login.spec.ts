import { spawn } from 'node:child_process'
import { createHash, createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { extractCookiePair } from 'utils/netx'
import { createGitRepository } from '../common/fixtures.js'
import { CLI_ENTRYPOINT, createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const SESSION_SECRET = 'cli-oidc-login-e2e-session-secret-32chars!'
let activeCtx: E2ETestContext | null = null
const activeServers: Server[] = []

// Tests -----------------------------------------------------------------------
describe('given a cloud OIDC difflab-web server with no static API token', () => {
  it('when completing browser OIDC difflab login, then credentials.json (0600) powers difflab sync with zero env vars and difflab logout clears it', async () => {
    // Arrange
    const ctx = await createE2EContext('cli', 'login', 'oidc-login-sync-logout')
    activeCtx = ctx
    const idp = await startMockOidcIdp()
    const pgServer = await ctx.startPostgres()
    const s3 = await ctx.startS3Emulator()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

    const db = await DifflabDb.fromConfig({
      dialect: 'postgres',
      connectionString: pgServer.connectionString,
    })
    const alice = await db.users.createUser({
      email: 'alice@example.com',
      displayName: 'Alice',
    })
    const personal = await db.organizations.createPersonalAccount({
      handle: 'alice',
      userId: alice.id,
      displayName: 'Alice',
    })
    await db.workspaces.createWorkspace(
      'LOGINW',
      'Login Sync Workspace',
      ['https://github.com/difflab-io/login-sync-repo'],
      { organizationId: personal.organization.id, userId: alice.id },
    )
    await db.close()

    const server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_AUTH_PROVIDER: 'oidc',
        DIFFLAB_API_TOKEN: undefined,
        OIDC_ISSUER_URL: idp.issuerUrl,
        OIDC_CLIENT_ID: 'difflab-web',
        OIDC_CLIENT_SECRET: 'oidc-e2e-secret',
        SESSION_SECRET,
        DIFFLAB_STORAGE_PROVIDER: 's3',
        DIFFLAB_STORAGE_BUCKET: s3.bucket,
        DIFFLAB_STORAGE_REGION: s3.region,
        DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
        DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
        DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
        DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
      },
    })

    // Security check: /cli/login rejects non-loopback callbacks
    const evilResp = await fetch(
      `${server.apiUrl}/cli/login?callback=${encodeURIComponent('https://evil.example.com/steal')}&state=abc`,
      { redirect: 'manual' },
    )
    expect(evilResp.status).toBe(200)
    expect(await evilResp.text()).toContain('Invalid CLI callback URL')

    // Act 1: launch `difflab login --url <server.apiUrl> --no-open`
    const loginProc = spawn(
      process.execPath,
      [CLI_ENTRYPOINT, 'login', '--url', server.apiUrl, '--no-open'],
      {
        cwd: ctx.workspaceDir,
        env: {
          ...process.env,
          DIFFLAB_HOME: ctx.difflabHome,
          DIFFLAB_NO_BROWSER: '1',
          DIFFLAB_MODE: '',
          DIFFLAB_API_URL: '',
          DIFFLAB_API_TOKEN: '',
          DIFFLAB_ORG: '',
          DIFFLAB_USER_ID: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )

    let loginStdout = ''
    let loginStderr = ''
    const loginUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
      const timer = setTimeout(
        () =>
          rejectUrl(
            new Error(
              `Timed out waiting for Login URL.\nstdout: ${loginStdout}\nstderr: ${loginStderr}`,
            ),
          ),
        10_000,
      )
      loginProc.stdout.on('data', (chunk: Buffer) => {
        loginStdout += chunk.toString('utf8')
        const match = loginStdout.match(/Login URL:\s*(https?:\/\/\S+)/)
        if (match?.[1]) {
          clearTimeout(timer)
          resolveUrl(match[1])
        }
      })
      loginProc.stderr.on('data', (chunk: Buffer) => {
        loginStderr += chunk.toString('utf8')
      })
      loginProc.once('exit', (code) => {
        clearTimeout(timer)
        rejectUrl(new Error(`difflab login exited early (${code}): ${loginStderr}`))
      })
    })

    const loginExitPromise = new Promise<number>((resolveExit) => {
      loginProc.once('exit', (code) => resolveExit(code ?? 1))
    })

    // Act 2: complete standard Better Auth OIDC PKCE sign-in returning to /cli/login?...
    const parsedLoginUrl = new URL(loginUrl)
    const returnTo = `${parsedLoginUrl.pathname}${parsedLoginUrl.search}`
    const startAuthResp = await fetch(`${server.apiUrl}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: server.apiUrl,
      },
      body: JSON.stringify({
        provider: 'oidc',
        callbackURL: returnTo,
        disableRedirect: true,
      }),
    })
    expect(startAuthResp.status).toBe(200)
    const startAuthBody = (await startAuthResp.json()) as { url: string }
    const authorizeUrl = new URL(startAuthBody.url)
    const txCookie = startAuthResp.headers.getSetCookie().map(extractCookiePair).join('; ')

    const authCode = idp.issueCode({
      nonce: authorizeUrl.searchParams.get('nonce')!,
      codeChallenge: authorizeUrl.searchParams.get('code_challenge')!,
      email: 'alice@example.com',
      name: 'Alice',
      sub: alice.id,
    })
    const oidcCallback = new URL(`${server.apiUrl}/api/auth/callback/oidc`)
    oidcCallback.searchParams.set('code', authCode)
    oidcCallback.searchParams.set('state', authorizeUrl.searchParams.get('state')!)

    const oidcCallbackResp = await fetch(oidcCallback, {
      headers: { cookie: txCookie },
      redirect: 'manual',
    })
    expect(oidcCallbackResp.status).toBe(302)
    expect(oidcCallbackResp.headers.get('location')).toBe(returnTo)
    const sessionCookie = oidcCallbackResp.headers.getSetCookie().map(extractCookiePair).join('; ')

    // Act 3: browser hits /cli/login?... with authenticated OIDC session cookie -> redirects to CLI loopback
    const handoffResp = await fetch(loginUrl, {
      headers: { cookie: sessionCookie },
      redirect: 'manual',
    })
    expect(handoffResp.status).toBe(302)
    const loopbackTarget = handoffResp.headers.get('location')
    expect(loopbackTarget).toBeTruthy()
    expect(loopbackTarget!.startsWith('http://127.0.0.1:')).toBe(true)

    const loopbackResp = await fetch(loopbackTarget!)
    expect(loopbackResp.status).toBe(200)
    expect(await loopbackResp.text()).toContain('Signed in to Difflab')

    const loginExitCode = await loginExitPromise
    expect(loginExitCode).toBe(0)
    expect(loginStdout).toContain(`Logged in to ${server.apiUrl}`)

    // Assert credentials.json exists with 0600 permissions and valid fields
    const credsPath = join(ctx.difflabHome, 'credentials.json')
    const credsStat = await stat(credsPath)
    expect(credsStat.mode & 0o777).toBe(0o600)
    const creds = JSON.parse(await readFile(credsPath, 'utf8')) as {
      apiUrl: string
      token: string
      handle?: string
      email?: string
    }
    expect(creds.apiUrl).toBe(server.apiUrl)
    expect(creds.token.split('.')).toHaveLength(3)
    expect(creds.handle).toBe('alice')
    expect(creds.email).toBe('alice@example.com')

    // Act 4: run `difflab init` and `difflab sync --json` with ZERO auth/API env vars!
    const zeroEnv: Record<string, string | undefined> = {
      DIFFLAB_MODE: undefined,
      DIFFLAB_API_URL: undefined,
      DIFFLAB_API_TOKEN: undefined,
      DIFFLAB_ORG: undefined,
      DIFFLAB_USER_ID: undefined,
    }
    const repo = await createGitRepository(ctx.workspaceDir, {
      subpath: 'checkout-zero-env',
      originUrl: 'https://github.com/difflab-io/login-sync-repo.git',
    })
    const initRes = await ctx.runCli(['init', 'LOGINW'], { cwd: repo, env: zeroEnv })
    expect(initRes.exitCode).toBe(0)

    const planDir = join(repo, '.difflab', 'plans', '261206-oidc-login-sync')
    await mkdir(planDir, { recursive: true })
    await writeFile(
      join(planDir, 'PLAN.md'),
      '# Zero Env Sync Plan\n\n- **Status:** draft\n\nSynced via browser OIDC CLI login.\n',
      'utf8',
    )

    const syncRes = await ctx.runCli(['sync', '--json'], { cwd: repo, env: zeroEnv })
    expect(syncRes.exitCode).toBe(0)
    const syncSummary = JSON.parse(syncRes.stdout) as { uploaded: number; downloaded: number }
    expect(syncSummary.uploaded).toBe(1)
    expect(syncSummary.downloaded).toBe(0)

    // Act 5: run `difflab logout` and verify credentials.json is removed
    const logoutRes = await ctx.runCli(['logout'], { env: zeroEnv })
    expect(logoutRes.exitCode).toBe(0)
    expect(logoutRes.stdout).toContain('Logged out')
    await expect(stat(credsPath)).rejects.toThrow()
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  if (activeCtx) {
    await activeCtx.cleanup()
    activeCtx = null
  }
})

// Helpers ---------------------------------------------------------------------
type IssuedCode = {
  nonce: string
  codeChallenge: string
  email: string
  name: string
  sub: string
}

async function startMockOidcIdp(): Promise<{
  issuerUrl: string
  issueCode: (input: IssuedCode) => string
}> {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const publicJwk = {
    ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid: 'mock-e2e-kid',
    alg: 'RS256',
    use: 'sig',
  }
  const codes = new Map<string, IssuedCode>()
  let issuerUrl = ''

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', issuerUrl)
    if (reqUrl.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          issuer: issuerUrl,
          authorization_endpoint: `${issuerUrl}/authorize`,
          token_endpoint: `${issuerUrl}/token`,
          userinfo_endpoint: `${issuerUrl}/userinfo`,
          jwks_uri: `${issuerUrl}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
        }),
      )
      return
    }
    if (reqUrl.pathname === '/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ keys: [publicJwk] }))
      return
    }
    if (reqUrl.pathname === '/token' && req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
      const code = params.get('code') ?? ''
      const verifier = params.get('code_verifier') ?? ''
      const entry = codes.get(code)
      if (!entry) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_grant' }))
        return
      }
      const computedChallenge = createHash('sha256').update(verifier).digest('base64url')
      if (computedChallenge !== entry.codeChallenge) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_grant' }))
        return
      }
      codes.delete(code)
      const now = Math.floor(Date.now() / 1000)
      const idToken = signRs256Jwt(
        { alg: 'RS256', typ: 'JWT', kid: 'mock-e2e-kid' },
        {
          iss: issuerUrl,
          sub: entry.sub,
          aud: 'difflab-web',
          iat: now,
          exp: now + 300,
          nonce: entry.nonce,
          email: entry.email,
          email_verified: true,
          name: entry.name,
        },
        privateKey,
      )
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          access_token: `access-${entry.sub}`,
          token_type: 'Bearer',
          expires_in: 300,
          id_token: idToken,
        }),
      )
      return
    }
    if (reqUrl.pathname === '/userinfo') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ sub: 'alice', email: 'alice@example.com', name: 'Alice' }))
      return
    }
    res.writeHead(404)
    res.end('Not found')
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  activeServers.push(server)
  const port = (server.address() as AddressInfo).port
  issuerUrl = `http://127.0.0.1:${port}`

  let seq = 0
  return {
    issuerUrl,
    issueCode(input) {
      seq += 1
      const code = `mock-code-${seq}`
      codes.set(code, input)
      return code
    },
  }
}

function signRs256Jwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: KeyObject,
): string {
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url')
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signingInput = `${encodedHeader}.${encodedPayload}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  signer.end()
  const signature = signer.sign(privateKey).toString('base64url')
  return `${signingInput}.${signature}`
}
