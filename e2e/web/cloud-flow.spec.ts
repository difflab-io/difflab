import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = process.env.DIFFLAB_E2E_API_TOKEN?.trim() || 'cloud-flow-e2e-token'
const EXTERNAL_BASE_URL = process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given a target-agnostic cloud difflab-web instance', () => {
  it('when Alice syncs a personal workspace, transfers to a team org, and Bob syncs his own plan and review, then visibility, transfer, and Mine/All UI work end to end', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'cloud-flow', 'full-multi-user-journey')
    activeCtx = ctx

    let serverUrl = EXTERNAL_BASE_URL
    let aliceId: string
    let bobId: string
    let personalOrgId: string
    let teamOrgId: string

    if (!EXTERNAL_BASE_URL) {
      const pgServer = await ctx.startPostgres()
      const s3 = await ctx.startS3Emulator()
      await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

      const db = await DifflabDb.fromConfig({
        dialect: 'postgres',
        connectionString: pgServer.connectionString,
      })
      const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
      const bob = await db.users.createUser({ email: 'bob@example.com', displayName: 'Bob' })
      const personal = await db.organizations.createPersonalAccount({
        userId: alice.id,
        handle: 'alice',
      })
      const teamOrg = await db.organizations.createOrganization({
        slug: 'cloudvoyant',
        name: 'Cloudvoyant',
        ownerUserId: alice.id,
      })
      await db.organizations.upsertMember({
        organizationId: teamOrg.organization.id,
        userId: bob.id,
        role: 'member',
      })
      await db.close()

      aliceId = alice.id
      bobId = bob.id
      personalOrgId = personal.organization.id
      teamOrgId = teamOrg.organization.id

      const server = await ctx.startApiServer({
        mode: 'cloud',
        env: {
          DATABASE_URL: pgServer.connectionString,
          DIFFLAB_API_TOKEN: TOKEN,
          DIFFLAB_STORAGE_PROVIDER: 's3',
          DIFFLAB_S3_BUCKET: s3.bucket,
          DIFFLAB_S3_REGION: s3.region,
          DIFFLAB_S3_ENDPOINT: s3.endpoint,
          DIFFLAB_S3_ACCESS_KEY_ID: s3.accessKeyId,
          DIFFLAB_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
          DIFFLAB_S3_FORCE_PATH_STYLE: 'true',
        },
      })
      serverUrl = server.serverUrl
    } else {
      // Remote DIFFLAB_E2E_BASE_URL smoke path: verify health and reserved handle rejection over HTTP
      const health = await fetch(`${serverUrl}/api/health`)
      expect(health.status).toBe(200)
      const reserved = await fetch(`${serverUrl}/wiki/PROJ1`)
      expect(reserved.status).toBe(404)
      return
    }

    const alicePersonalHeaders = {
      authorization: `Bearer ${TOKEN}`,
      'x-difflab-org': personalOrgId,
      'x-difflab-user': aliceId,
      'content-type': 'application/json',
    }
    const aliceOrgHeaders = {
      authorization: `Bearer ${TOKEN}`,
      'x-difflab-org': teamOrgId,
      'x-difflab-user': aliceId,
      'content-type': 'application/json',
    }
    const bobOrgHeaders = {
      authorization: `Bearer ${TOKEN}`,
      'x-difflab-org': teamOrgId,
      'x-difflab-user': bobId,
      'content-type': 'application/json',
    }

    // 1. Alice creates a private workspace under her personal account and syncs via CLI
    const createWs = await fetch(`${serverUrl}/api/workspaces`, {
      method: 'POST',
      headers: alicePersonalHeaders,
      body: JSON.stringify({
        key: 'FLOW1',
        name: 'Flow One',
        repositoryUrls: ['https://github.com/difflab-io/flow-one'],
      }),
    })
    expect(createWs.status).toBe(201)

    const aliceRepo = await createGitRepository(ctx.workspaceDir, {
      subpath: 'alice-repo',
      originUrl: 'https://github.com/difflab-io/flow-one.git',
    })
    const aliceEnv = {
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: serverUrl,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_ORG: personalOrgId,
      DIFFLAB_USER_ID: aliceId,
    }
    expect((await ctx.runCli(['init', 'FLOW1'], { cwd: aliceRepo, env: aliceEnv })).exitCode).toBe(
      0,
    )
    const alicePlanDir = join(aliceRepo, '.difflab', 'plans', '261205-alice-spec')
    await mkdir(alicePlanDir, { recursive: true })
    await writeFile(
      join(alicePlanDir, 'PLAN.md'),
      '# Alice Spec Plan\n\n- **Status:** in progress\n',
      'utf8',
    )
    expect((await ctx.runCli(['sync'], { cwd: aliceRepo, env: aliceEnv })).exitCode).toBe(0)

    // 2. Private workspace blocks unauthenticated read; public allows it
    expect((await fetch(`${serverUrl}/alice/FLOW1`, { redirect: 'manual' })).status).toBe(302)
    expect(
      (
        await fetch(`${serverUrl}/api/workspaces/FLOW1`, {
          method: 'PATCH',
          headers: alicePersonalHeaders,
          body: JSON.stringify({ visibility: 'public' }),
        })
      ).status,
    ).toBe(200)
    expect((await fetch(`${serverUrl}/alice/FLOW1`)).status).toBe(200)

    // 3. Transfer workspace to cloudvoyant and confirm org -> personal is forbidden (403)
    const transferRes = await fetch(`${serverUrl}/api/workspaces/FLOW1/transfer`, {
      method: 'POST',
      headers: alicePersonalHeaders,
      body: JSON.stringify({ targetOrganizationSlug: 'cloudvoyant' }),
    })
    expect(transferRes.status).toBe(200)
    const reverseRes = await fetch(`${serverUrl}/api/workspaces/FLOW1/transfer`, {
      method: 'POST',
      headers: aliceOrgHeaders,
      body: JSON.stringify({ targetOrganizationSlug: 'alice' }),
    })
    expect(reverseRes.status).toBe(403)

    // 4. Bob syncs his own plan and review into cloudvoyant
    const bobHome = join(ctx.rootDir, 'bob-difflab-home')
    const bobRepo = await createGitRepository(ctx.workspaceDir, {
      subpath: 'bob-repo',
      originUrl: 'https://github.com/difflab-io/flow-one.git',
    })
    const bobEnv = {
      DIFFLAB_HOME: bobHome,
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: serverUrl,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_ORG: teamOrgId,
      DIFFLAB_USER_ID: bobId,
    }
    expect((await ctx.runCli(['init', 'FLOW1'], { cwd: bobRepo, env: bobEnv })).exitCode).toBe(0)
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
      await fetch(`${serverUrl}/cloudvoyant/FLOW1/plans`, { headers: aliceOrgHeaders })
    ).text()
    expect(alicePlansMine).toContain('Alice Spec Plan')
    expect(alicePlansMine).not.toContain('Bob Spec Plan')

    const alicePlansAll = await (
      await fetch(`${serverUrl}/cloudvoyant/FLOW1/plans?author=all`, { headers: aliceOrgHeaders })
    ).text()
    expect(alicePlansAll).toContain('Alice Spec Plan')
    expect(alicePlansAll).toContain('Bob Spec Plan')

    const bobReviewsDefault = await (
      await fetch(`${serverUrl}/cloudvoyant/FLOW1/reviews`, { headers: bobOrgHeaders })
    ).text()
    expect(bobReviewsDefault).toContain('Bob Code Review')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
