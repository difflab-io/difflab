import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const EXTERNAL_BASE_URL = process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
const DEFAULT_TOKEN = EXTERNAL_BASE_URL ? 'difflab-self-hosted-dev-token' : 'cloud-flow-e2e-token'
const API_TOKEN = process.env.DIFFLAB_E2E_API_TOKEN?.trim() || DEFAULT_TOKEN
let activeCtx: E2ETestContext | null = null

type IdentityAuth = {
  readonly userId: string
  readonly authHeaders: Record<string, string>
  readonly cliToken: string
}

// Tests -----------------------------------------------------------------------
describe('given a target-agnostic cloud difflab-web instance', () => {
  it('when Alice syncs a personal workspace, transfers to a team org, and Bob syncs his own plan and review, then visibility, transfer, and Mine/All UI work end to end', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'cloud-flow', 'full-multi-user-journey')
    activeCtx = ctx

    const runId = Date.now().toString(36).slice(-5)
    let serverUrl = EXTERNAL_BASE_URL
    let alice: IdentityAuth
    let bob: IdentityAuth
    let personalHandle: string
    let personalOrgId: string
    let teamSlug: string
    let teamOrgId: string
    let workspaceKey: string

    if (!EXTERNAL_BASE_URL) {
      const pgServer = await ctx.startPostgres()
      const s3 = await ctx.startS3Emulator()
      await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

      const db = await DifflabDb.fromConfig({
        dialect: 'postgres',
        connectionString: pgServer.connectionString,
      })
      const aliceUser = await db.users.createUser({
        email: 'alice@example.com',
        displayName: 'Alice',
      })
      const bobUser = await db.users.createUser({ email: 'bob@example.com', displayName: 'Bob' })
      const personal = await db.organizations.createPersonalAccount({
        userId: aliceUser.id,
        handle: 'alice',
      })
      const teamOrg = await db.organizations.createOrganization({
        slug: 'cloudvoyant',
        name: 'Cloudvoyant',
        ownerUserId: aliceUser.id,
      })
      await db.organizations.upsertMember({
        organizationId: teamOrg.organization.id,
        userId: bobUser.id,
        role: 'member',
      })
      await db.close()

      const server = await ctx.startApiServer({
        mode: 'cloud',
        env: {
          DATABASE_URL: pgServer.connectionString,
          DIFFLAB_API_TOKEN: API_TOKEN,
          DIFFLAB_STORAGE_PROVIDER: 's3',
          DIFFLAB_STORAGE_BUCKET: s3.bucket,
          DIFFLAB_STORAGE_REGION: s3.region,
          DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
          DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
          DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
          DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
        },
      })
      serverUrl = server.serverUrl
      alice = {
        userId: aliceUser.id,
        authHeaders: { authorization: `Bearer ${API_TOKEN}`, 'x-difflab-user': aliceUser.id },
        cliToken: API_TOKEN,
      }
      bob = {
        userId: bobUser.id,
        authHeaders: { authorization: `Bearer ${API_TOKEN}`, 'x-difflab-user': bobUser.id },
        cliToken: API_TOKEN,
      }
      personalHandle = 'alice'
      personalOrgId = personal.organization.id
      teamSlug = 'cloudvoyant'
      teamOrgId = teamOrg.organization.id
      workspaceKey = 'FLOW1'
    } else {
      // External target (local Docker Compose with Postgres+RustFS+Dex OR deployed difflab-io):
      // authenticate purely over HTTP via pre-supplied cookies or OIDC password login.
      const health = await fetch(`${serverUrl}/api/health`)
      expect(health.status).toBe(200)
      expect((await fetch(`${serverUrl}/wiki/PROJ1`)).status).toBe(404)

      alice = await authenticateExternalUser(serverUrl, {
        cookie: process.env.DIFFLAB_E2E_USER1_COOKIE,
        token: process.env.DIFFLAB_E2E_USER1_TOKEN || API_TOKEN,
        email: process.env.DIFFLAB_E2E_USER1_EMAIL || 'alice@example.com',
        password: process.env.DIFFLAB_E2E_USER1_PASSWORD || 'password',
      })
      bob = await authenticateExternalUser(serverUrl, {
        cookie: process.env.DIFFLAB_E2E_USER2_COOKIE,
        token: process.env.DIFFLAB_E2E_USER2_TOKEN || API_TOKEN,
        email: process.env.DIFFLAB_E2E_USER2_EMAIL || 'bob@example.com',
        password: process.env.DIFFLAB_E2E_USER2_PASSWORD || 'password',
      })

      const alicePersonal = await ensurePersonalAccount(serverUrl, alice, `alice-${runId}`)
      await ensurePersonalAccount(serverUrl, bob, `bob-${runId}`)
      personalHandle = alicePersonal.slug
      personalOrgId = alicePersonal.id

      teamSlug = `e2e-org-${runId}`
      const createOrgRes = await fetch(`${serverUrl}/api/organizations`, {
        method: 'POST',
        headers: { ...alice.authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ slug: teamSlug, name: `Cloudvoyant E2E ${runId}` }),
      })
      expect(createOrgRes.status).toBe(201)
      const createdOrg = (await createOrgRes.json()) as {
        organization: { id: string; slug: string }
        defaultTeam: { slug: string }
      }
      teamOrgId = createdOrg.organization.id

      const addBobRes = await fetch(
        `${serverUrl}/api/organizations/${teamSlug}/teams/${createdOrg.defaultTeam.slug}/members`,
        {
          method: 'POST',
          headers: { ...alice.authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ userId: bob.userId, role: 'member' }),
        },
      )
      expect(addBobRes.status).toBe(200)
      workspaceKey = `FLOW${runId.toUpperCase()}`
    }

    const alicePersonalHeaders = {
      ...alice.authHeaders,
      'x-difflab-org': personalOrgId,
      'content-type': 'application/json',
    }
    const aliceOrgHeaders = {
      ...alice.authHeaders,
      'x-difflab-org': teamOrgId,
      'content-type': 'application/json',
    }
    const bobOrgHeaders = {
      ...bob.authHeaders,
      'x-difflab-org': teamOrgId,
      'content-type': 'application/json',
    }
    const repoUrl = `https://github.com/difflab-io/flow-${runId}`

    // 1. Alice creates a private workspace under her personal account and syncs via CLI
    const createWs = await fetch(`${serverUrl}/api/workspaces`, {
      method: 'POST',
      headers: alicePersonalHeaders,
      body: JSON.stringify({
        key: workspaceKey,
        name: `Flow ${workspaceKey}`,
        repositoryUrls: [repoUrl],
      }),
    })
    expect(createWs.status).toBe(201)

    const aliceRepo = await createGitRepository(ctx.workspaceDir, {
      subpath: 'alice-repo',
      originUrl: `${repoUrl}.git`,
    })
    const aliceEnv = {
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: serverUrl,
      DIFFLAB_API_TOKEN: alice.cliToken,
      DIFFLAB_ORG: personalOrgId,
      DIFFLAB_USER_ID: alice.userId,
    }
    expect(
      (await ctx.runCli(['init', workspaceKey], { cwd: aliceRepo, env: aliceEnv })).exitCode,
    ).toBe(0)
    const alicePlanDir = join(aliceRepo, '.difflab', 'plans', '261205-alice-spec')
    await mkdir(alicePlanDir, { recursive: true })
    await writeFile(
      join(alicePlanDir, 'PLAN.md'),
      '# Alice Spec Plan\n\n- **Status:** in progress\n',
      'utf8',
    )
    expect((await ctx.runCli(['sync'], { cwd: aliceRepo, env: aliceEnv })).exitCode).toBe(0)

    // 2. Private workspace blocks unauthenticated read; public allows it
    expect(
      (await fetch(`${serverUrl}/${personalHandle}/${workspaceKey}`, { redirect: 'manual' }))
        .status,
    ).toBe(302)
    expect(
      (
        await fetch(`${serverUrl}/api/workspaces/${workspaceKey}`, {
          method: 'PATCH',
          headers: alicePersonalHeaders,
          body: JSON.stringify({ visibility: 'public' }),
        })
      ).status,
    ).toBe(200)
    expect((await fetch(`${serverUrl}/${personalHandle}/${workspaceKey}`)).status).toBe(200)

    // 3. Transfer workspace to team org and confirm org -> personal is forbidden (403)
    const transferRes = await fetch(`${serverUrl}/api/workspaces/${workspaceKey}/transfer`, {
      method: 'POST',
      headers: alicePersonalHeaders,
      body: JSON.stringify({ targetOrganizationSlug: teamSlug }),
    })
    expect(transferRes.status).toBe(200)
    const reverseRes = await fetch(`${serverUrl}/api/workspaces/${workspaceKey}/transfer`, {
      method: 'POST',
      headers: aliceOrgHeaders,
      body: JSON.stringify({ targetOrganizationSlug: personalHandle }),
    })
    expect(reverseRes.status).toBe(403)

    // 4. Bob syncs his own plan and review into the team org
    const bobHome = join(ctx.rootDir, 'bob-difflab-home')
    const bobRepo = await createGitRepository(ctx.workspaceDir, {
      subpath: 'bob-repo',
      originUrl: `${repoUrl}.git`,
    })
    const bobEnv = {
      DIFFLAB_HOME: bobHome,
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: serverUrl,
      DIFFLAB_API_TOKEN: bob.cliToken,
      DIFFLAB_ORG: teamOrgId,
      DIFFLAB_USER_ID: bob.userId,
    }
    expect((await ctx.runCli(['init', workspaceKey], { cwd: bobRepo, env: bobEnv })).exitCode).toBe(
      0,
    )
    const bobPlanDir = join(bobRepo, '.difflab', 'plans', '261205-bob-spec')
    const bobReviewDir = join(bobRepo, '.difflab', 'reviews', '261205-bob-review')
    await mkdir(bobPlanDir, { recursive: true })
    await mkdir(bobReviewDir, { recursive: true })
    await writeFile(join(bobPlanDir, 'PLAN.md'), '# Bob Spec Plan\n\n- **Status:** draft\n', 'utf8')
    await writeFile(
      join(bobReviewDir, 'REVIEW.md'),
      '# Bob Code Review\n\n- **Status:** open\n',
      'utf8',
    )
    expect((await ctx.runCli(['sync'], { cwd: bobRepo, env: bobEnv })).exitCode).toBe(0)

    // 5. Verify SSR Plans (Mine default vs All toggle) and Reviews (All default)
    const alicePlansMine = await (
      await fetch(`${serverUrl}/${teamSlug}/${workspaceKey}/plans`, { headers: aliceOrgHeaders })
    ).text()
    expect(alicePlansMine).toContain('Alice Spec Plan')
    expect(alicePlansMine).not.toContain('Bob Spec Plan')

    const alicePlansAll = await (
      await fetch(`${serverUrl}/${teamSlug}/${workspaceKey}/plans?author=all`, {
        headers: aliceOrgHeaders,
      })
    ).text()
    expect(alicePlansAll).toContain('Alice Spec Plan')
    expect(alicePlansAll).toContain('Bob Spec Plan')

    const bobReviewsDefault = await (
      await fetch(`${serverUrl}/${teamSlug}/${workspaceKey}/reviews`, { headers: bobOrgHeaders })
    ).text()
    expect(bobReviewsDefault).toContain('Bob Code Review')
  }, 60000)
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})

// Helpers ---------------------------------------------------------------------
async function authenticateExternalUser(
  serverUrl: string,
  options: { cookie?: string; token: string; email: string; password: string },
): Promise<IdentityAuth> {
  const cookieHeader = options.cookie?.trim()
    ? options.cookie.trim()
    : await loginViaDexOidc(serverUrl, options.email, options.password)
  const healthRes = await fetch(`${serverUrl}/api/health`, {
    headers: { cookie: cookieHeader },
  })
  expect(healthRes.status).toBe(200)
  const health = (await healthRes.json()) as {
    auth?: { authenticated?: boolean; user?: { id?: string } | null }
  }
  expect(health.auth?.authenticated).toBe(true)
  const userId = health.auth?.user?.id
  if (!userId) {
    throw new Error(`Authenticated session for ${options.email} did not include userId`)
  }
  return { userId, authHeaders: { cookie: cookieHeader }, cliToken: options.token }
}

async function loginViaDexOidc(
  serverUrl: string,
  email: string,
  password: string,
): Promise<string> {
  const initRes = await fetch(`${serverUrl}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: serverUrl },
    body: JSON.stringify({ provider: 'oidc', callbackURL: '/', disableRedirect: true }),
  })
  expect(initRes.status).toBe(200)
  const initCookies = extractCookiePairs(initRes.headers.getSetCookie())
  const initJson = (await initRes.json()) as { url?: string }
  if (!initJson.url) {
    throw new Error('OIDC sign-in did not return an authorization URL')
  }

  // Follow Dex /dex/auth redirect to the local password login form
  let currentUrl = initJson.url
  let formHtml = ''
  for (let hop = 0; hop < 5; hop++) {
    const resp = await fetch(currentUrl, { redirect: 'manual' })
    const loc = resp.headers.get('location')
    if (resp.status >= 300 && resp.status < 400 && loc) {
      currentUrl = new URL(loc, currentUrl).toString()
      continue
    }
    formHtml = await resp.text()
    break
  }

  const actionMatch = formHtml.match(/<form[^>]*action="([^"]+)"/i)
  const rawAction = actionMatch ? actionMatch[1]!.replaceAll('&amp;', '&') : ''
  const postUrl = rawAction ? new URL(rawAction, currentUrl).toString() : currentUrl
  const loginRes = await fetch(postUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ login: email, password }).toString(),
    redirect: 'manual',
  })

  // Follow Dex approval/callback redirects until we reach difflab-web's callback URL
  let callbackUrl = loginRes.headers.get('location')
    ? new URL(loginRes.headers.get('location')!, postUrl).toString()
    : ''
  for (let hop = 0; hop < 5 && callbackUrl && !callbackUrl.startsWith(serverUrl); hop++) {
    const nextRes = await fetch(callbackUrl, { redirect: 'manual' })
    const loc = nextRes.headers.get('location')
    if (!loc) break
    callbackUrl = new URL(loc, callbackUrl).toString()
  }
  if (!callbackUrl.startsWith(serverUrl)) {
    throw new Error(`Dex OIDC login for ${email} did not redirect back to ${serverUrl}`)
  }

  const cbRes = await fetch(callbackUrl, {
    headers: { cookie: initCookies.join('; ') },
    redirect: 'manual',
  })
  expect(cbRes.status).toBe(302)
  const sessionCookies = extractCookiePairs(cbRes.headers.getSetCookie())
  if (sessionCookies.length === 0) {
    throw new Error(`OIDC callback for ${email} did not set session cookies`)
  }
  return sessionCookies.join('; ')
}

function extractCookiePairs(setCookies: string[]): string[] {
  return setCookies
    .map((header) => header.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.includes('='))
}

async function ensurePersonalAccount(
  serverUrl: string,
  identity: IdentityAuth,
  fallbackHandle: string,
): Promise<{ id: string; slug: string }> {
  const listRes = await fetch(`${serverUrl}/api/organizations`, {
    headers: identity.authHeaders,
  })
  expect(listRes.status).toBe(200)
  const listed = (await listRes.json()) as {
    organizations: Array<{ id: string; slug: string; kind: string }>
  }
  const existing = listed.organizations.find((org) => org.kind === 'personal')
  if (existing) return existing

  const createRes = await fetch(`${serverUrl}/api/users/me/personal-account`, {
    method: 'POST',
    headers: { ...identity.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ handle: fallbackHandle }),
  })
  expect(createRes.status).toBe(201)
  const created = (await createRes.json()) as { organization: { id: string; slug: string } }
  return created.organization
}
