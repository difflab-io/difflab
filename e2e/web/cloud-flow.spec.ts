import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const EXTERNAL_BASE_URL = process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
const DEFAULT_TOKEN = EXTERNAL_BASE_URL ? 'difflab-self-hosted-dev-token' : 'cloud-flow-e2e-token'
const API_TOKEN = process.env.DIFFLAB_E2E_API_TOKEN?.trim() || DEFAULT_TOKEN

type IdentityAuth = {
  readonly userId: string
  readonly authHeaders: Record<string, string>
  readonly cliToken: string
}

// Tests -----------------------------------------------------------------------
describe('given a cloud Difflab server with Alice, Bob, and a team organization', () => {
  let ctx: E2ETestContext
  let serverUrl: string
  let alice: IdentityAuth
  let bob: IdentityAuth
  let personalHandle: string
  let personalOrgId: string
  let teamSlug: string
  let teamOrgId: string
  let workspaceKey: string
  let repoUrl: string
  let alicePersonalHeaders: Record<string, string>
  let aliceOrgHeaders: Record<string, string>
  let bobOrgHeaders: Record<string, string>

  beforeAll(async () => {
    ctx = await createE2EContext('web', 'cloud-flow', 'full-multi-user-journey')
    const runId = Date.now().toString(36).slice(-5)
    serverUrl = EXTERNAL_BASE_URL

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
      expect((await fetch(`${serverUrl}/api/health`)).status).toBe(200)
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

    alicePersonalHeaders = {
      ...alice.authHeaders,
      'x-difflab-org': personalOrgId,
      'content-type': 'application/json',
    }
    aliceOrgHeaders = {
      ...alice.authHeaders,
      'x-difflab-org': teamOrgId,
      'content-type': 'application/json',
    }
    bobOrgHeaders = {
      ...bob.authHeaders,
      'x-difflab-org': teamOrgId,
      'content-type': 'application/json',
    }
    repoUrl = `https://github.com/difflab-io/flow-${runId}`
  })

  describe('when Alice creates a private personal workspace and syncs a plan', () => {
    let createStatus: number
    let syncExitCode: number

    beforeAll(async () => {
      const createWs = await fetch(`${serverUrl}/api/workspaces`, {
        method: 'POST',
        headers: alicePersonalHeaders,
        body: JSON.stringify({
          key: workspaceKey,
          name: `Flow ${workspaceKey}`,
          repositoryUrls: [repoUrl],
        }),
      })
      createStatus = createWs.status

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
      syncExitCode = (await ctx.runCli(['sync'], { cwd: aliceRepo, env: aliceEnv })).exitCode
    })

    it('then the workspace is created and the plan syncs cleanly', () => {
      expect(createStatus).toBe(201)
      expect(syncExitCode).toBe(0)
    })

    it('then unauthenticated visitors are redirected away from the private workspace', async () => {
      const res = await fetch(`${serverUrl}/${personalHandle}/${workspaceKey}`, {
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
    })
  })

  describe('when Alice makes the workspace public', () => {
    it('then unauthenticated visitors can view the workspace page', async () => {
      const patchRes = await fetch(`${serverUrl}/api/workspaces/${workspaceKey}`, {
        method: 'PATCH',
        headers: alicePersonalHeaders,
        body: JSON.stringify({ visibility: 'public' }),
      })
      expect(patchRes.status).toBe(200)

      const pageRes = await fetch(`${serverUrl}/${personalHandle}/${workspaceKey}`)
      expect(pageRes.status).toBe(200)
    })
  })

  describe('when Alice transfers the workspace to the team organization', () => {
    it('then the transfer succeeds', async () => {
      const res = await fetch(`${serverUrl}/api/workspaces/${workspaceKey}/transfer`, {
        method: 'POST',
        headers: alicePersonalHeaders,
        body: JSON.stringify({ targetOrganizationSlug: teamSlug }),
      })

      expect(res.status).toBe(200)
    })

    it('then transferring back from the organization to a personal account is forbidden (403)', async () => {
      const res = await fetch(`${serverUrl}/api/workspaces/${workspaceKey}/transfer`, {
        method: 'POST',
        headers: aliceOrgHeaders,
        body: JSON.stringify({ targetOrganizationSlug: personalHandle }),
      })

      expect(res.status).toBe(403)
    })
  })

  describe('given Bob syncs his own plan and review into the team workspace', () => {
    beforeAll(async () => {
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
      expect(
        (await ctx.runCli(['init', workspaceKey], { cwd: bobRepo, env: bobEnv })).exitCode,
      ).toBe(0)
      const bobPlanDir = join(bobRepo, '.difflab', 'plans', '261205-bob-spec')
      const bobReviewDir = join(bobRepo, '.difflab', 'reviews', '261205-bob-review')
      await mkdir(bobPlanDir, { recursive: true })
      await mkdir(bobReviewDir, { recursive: true })
      await writeFile(
        join(bobPlanDir, 'PLAN.md'),
        '# Bob Spec Plan\n\n- **Status:** draft\n',
        'utf8',
      )
      await writeFile(
        join(bobReviewDir, 'REVIEW.md'),
        '# Bob Code Review\n\n- **Status:** open\n',
        'utf8',
      )
      expect((await ctx.runCli(['sync'], { cwd: bobRepo, env: bobEnv })).exitCode).toBe(0)
    })

    it('when Alice views Plans without a filter, then it defaults to Mine', async () => {
      const html = await (
        await fetch(`${serverUrl}/${teamSlug}/${workspaceKey}/plans`, { headers: aliceOrgHeaders })
      ).text()

      expect(html).toContain('Alice Spec Plan')
      expect(html).not.toContain('Bob Spec Plan')
    })

    it('when Alice views Plans with author=all, then it shows both Alice and Bob plans', async () => {
      const html = await (
        await fetch(`${serverUrl}/${teamSlug}/${workspaceKey}/plans?author=all`, {
          headers: aliceOrgHeaders,
        })
      ).text()

      expect(html).toContain('Alice Spec Plan')
      expect(html).toContain('Bob Spec Plan')
    })

    it('when Bob views Reviews without a filter, then it shows his review', async () => {
      const html = await (
        await fetch(`${serverUrl}/${teamSlug}/${workspaceKey}/reviews`, { headers: bobOrgHeaders })
      ).text()

      expect(html).toContain('Bob Code Review')
    })
  })

  afterAll(async () => {
    await ctx?.cleanup()
  })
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
