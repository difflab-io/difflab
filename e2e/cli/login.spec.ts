import { spawn } from 'node:child_process'
import { createHash, createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { extractCookiePair } from 'utils/netx'
import { createGitRepository } from '../common/fixtures.js'
import { CLI_ENTRYPOINT, createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const SESSION_SECRET = 'cli-oidc-login-e2e-session-secret-32chars!'
const ZERO_AUTH_ENV: Record<string, string | undefined> = {
  DIFFLAB_MODE: undefined,
  DIFFLAB_API_URL: undefined,
  DIFFLAB_API_TOKEN: undefined,
  DIFFLAB_ORG: undefined,
  DIFFLAB_USER_ID: undefined,
}

const activeServers: Server[] = []

// Tests -----------------------------------------------------------------------
describe('given a cloud OIDC Difflab server with no static API token', () => {
  let ctx: E2ETestContext
  let idp: MockOidcIdp
  let apiUrl: string
  let aliceId: string
  let credsPath: string

  beforeAll(async () => {
    ctx = await createE2EContext('cli', 'login', 'oidc-login-sync-logout')
    credsPath = join(ctx.difflabHome, 'credentials.json')
    idp = await startMockOidcIdp()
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
    aliceId = alice.id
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
    apiUrl = server.apiUrl
  })

  describe('when a browser requests CLI login with a non-loopback callback', () => {
    it('then it rejects the callback URL', async () => {
      const res = await fetch(
        `${apiUrl}/cli/login?callback=${encodeURIComponent('https://evil.example.com/steal')}&state=abc`,
        { redirect: 'manual' },
      )

      expect(res.status).toBe(200)
      expect(await res.text()).toContain('Invalid CLI callback URL')
    })
  })

  describe('when a user completes browser OIDC login', () => {
    let loginExitCode: number
    let loginStdout: string
    let callbackHtml: string

    beforeAll(async () => {
      const result = await completeBrowserOidcLogin({
        ctx,
        apiUrl,
        idp,
        userId: aliceId,
        email: 'alice@example.com',
        name: 'Alice',
      })
      loginExitCode = result.exitCode
      loginStdout = result.stdout
      callbackHtml = result.callbackHtml
    })

    it('then the browser callback page confirms sign-in', () => {
      expect(callbackHtml).toContain('Signed in to Difflab')
    })

    it('then the CLI exits cleanly and confirms the server URL', () => {
      expect(loginExitCode).toBe(0)
      expect(loginStdout).toContain(`Logged in to ${apiUrl}`)
    })

    it('then credentials.json is written with 0600 permissions and user metadata', async () => {
      const credsStat = await stat(credsPath)
      const creds = JSON.parse(await readFile(credsPath, 'utf8')) as {
        apiUrl: string
        token: string
        handle?: string
        email?: string
      }

      expect(credsStat.mode & 0o777).toBe(0o600)
      expect(creds.apiUrl).toBe(apiUrl)
      expect(creds.token.split('.')).toHaveLength(3)
      expect(creds.handle).toBe('alice')
      expect(creds.email).toBe('alice@example.com')
    })
  })

  describe('given stored CLI credentials with no auth environment variables', () => {
    let repoDir: string

    beforeAll(async () => {
      repoDir = await createGitRepository(ctx.workspaceDir, {
        subpath: 'checkout-zero-env',
        originUrl: 'https://github.com/difflab-io/login-sync-repo.git',
      })
    })

    it('when initializing a repository in the remote workspace, then it succeeds', async () => {
      const res = await ctx.runCli(['init', 'LOGINW'], { cwd: repoDir, env: ZERO_AUTH_ENV })
      expect(res.exitCode).toBe(0)
    })

    it('when syncing a local plan, then it uploads the plan using stored credentials', async () => {
      const planDir = join(repoDir, '.difflab', 'plans', '261206-oidc-login-sync')
      await mkdir(planDir, { recursive: true })
      await writeFile(
        join(planDir, 'PLAN.md'),
        '# Zero Env Sync Plan\n\n- **Status:** draft\n\nSynced via browser OIDC CLI login.\n',
        'utf8',
      )

      const res = await ctx.runCli(['sync', '--json'], { cwd: repoDir, env: ZERO_AUTH_ENV })

      expect(res.exitCode).toBe(0)
      const summary = JSON.parse(res.stdout) as { uploaded: number; downloaded: number }
      expect(summary.uploaded).toBe(1)
      expect(summary.downloaded).toBe(0)
    })

    it('when logging out, then stored credentials are removed', async () => {
      const res = await ctx.runCli(['logout'], { env: ZERO_AUTH_ENV })

      expect(res.exitCode).toBe(0)
      expect(res.stdout).toContain('Logged out')
      await expect(stat(credsPath)).rejects.toThrow()
    })
  })

  // Cleanup -------------------------------------------------------------------
  afterAll(async () => {
    while (activeServers.length > 0) {
      const srv = activeServers.pop()!
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
    await ctx?.cleanup()
  })
})

// Helpers ---------------------------------------------------------------------
type IssuedCode = {
  nonce: string
  codeChallenge: string
  email: string
  name: string
  sub: string
}

type MockOidcIdp = {
  issuerUrl: string
  issueCode: (input: IssuedCode) => string
}

async function completeBrowserOidcLogin(input: {
  ctx: E2ETestContext
  apiUrl: string
  idp: MockOidcIdp
  userId: string
  email: string
  name: string
}): Promise<{ exitCode: number; stdout: string; callbackHtml: string }> {
  const loginProc = spawn(
    process.execPath,
    [CLI_ENTRYPOINT, 'login', '--url', input.apiUrl, '--no-open'],
    {
      cwd: input.ctx.workspaceDir,
      env: {
        ...process.env,
        DIFFLAB_HOME: input.ctx.difflabHome,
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

  let stdout = ''
  let stderr = ''
  const loginUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
    const timer = setTimeout(
      () =>
        rejectUrl(
          new Error(`Timed out waiting for Login URL.\nstdout: ${stdout}\nstderr: ${stderr}`),
        ),
      10_000,
    )
    loginProc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      const match = stdout.match(/Login URL:\s*(https?:\/\/\S+)/)
      if (match?.[1]) {
        clearTimeout(timer)
        resolveUrl(match[1])
      }
    })
    loginProc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    loginProc.once('exit', (code) => {
      clearTimeout(timer)
      rejectUrl(new Error(`difflab login exited early (${code}): ${stderr}`))
    })
  })

  const exitPromise = new Promise<number>((resolveExit) => {
    loginProc.once('exit', (code) => resolveExit(code ?? 1))
  })

  const parsedLoginUrl = new URL(loginUrl)
  const returnTo = `${parsedLoginUrl.pathname}${parsedLoginUrl.search}`
  const startAuthResp = await fetch(`${input.apiUrl}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: input.apiUrl },
    body: JSON.stringify({ provider: 'oidc', callbackURL: returnTo, disableRedirect: true }),
  })
  expect(startAuthResp.status).toBe(200)
  const startAuthBody = (await startAuthResp.json()) as { url: string }
  const authorizeUrl = new URL(startAuthBody.url)
  const txCookie = startAuthResp.headers.getSetCookie().map(extractCookiePair).join('; ')

  const authCode = input.idp.issueCode({
    nonce: authorizeUrl.searchParams.get('nonce')!,
    codeChallenge: authorizeUrl.searchParams.get('code_challenge')!,
    email: input.email,
    name: input.name,
    sub: input.userId,
  })
  const oidcCallback = new URL(`${input.apiUrl}/api/auth/callback/oidc`)
  oidcCallback.searchParams.set('code', authCode)
  oidcCallback.searchParams.set('state', authorizeUrl.searchParams.get('state')!)

  const oidcCallbackResp = await fetch(oidcCallback, {
    headers: { cookie: txCookie },
    redirect: 'manual',
  })
  expect(oidcCallbackResp.status).toBe(302)
  const sessionCookie = oidcCallbackResp.headers.getSetCookie().map(extractCookiePair).join('; ')

  const handoffResp = await fetch(loginUrl, {
    headers: { cookie: sessionCookie },
    redirect: 'manual',
  })
  expect(handoffResp.status).toBe(302)
  const loopbackTarget = handoffResp.headers.get('location')!
  expect(loopbackTarget.startsWith('http://127.0.0.1:')).toBe(true)

  const loopbackResp = await fetch(loopbackTarget)
  expect(loopbackResp.status).toBe(200)
  const callbackHtml = await loopbackResp.text()
  const exitCode = await exitPromise

  return { exitCode, stdout, callbackHtml }
}

async function startMockOidcIdp(): Promise<MockOidcIdp> {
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
