import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'sync-e2e-token'
let activeCtx: E2ETestContext | null = null

async function bootCloudSyncEnv(label: string) {
  const ctx = await createE2EContext('web', 'artifacts-sync', label)
  activeCtx = ctx
  const pgServer = await ctx.startPostgres()
  const s3 = await ctx.startS3Emulator()
  await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

  const db = await DifflabDb.fromConfig({
    dialect: 'postgres',
    connectionString: pgServer.connectionString,
  })
  const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
  const bob = await db.users.createUser({ email: 'bob@example.com', displayName: 'Bob' })
  const personalAlice = await db.organizations.createPersonalAccount({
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
  const otherOrg = await db.organizations.createOrganization({
    slug: 'rival-org',
    name: 'Rival Org',
    ownerUserId: bob.id,
  })
  await db.workspaces.createWorkspace(
    'PROJ1',
    'Alice Project',
    ['https://github.com/difflab-io/proj1'],
    { organizationId: personalAlice.organization.id, userId: alice.id },
  )
  await db.workspaces.createWorkspace(
    'DIFF',
    'Difflab Org Workspace',
    ['https://github.com/difflab-io/difflab'],
    { organizationId: teamOrg.organization.id, userId: alice.id },
  )
  await db.close()

  const server = await ctx.startApiServer({
    mode: 'cloud',
    env: {
      DATABASE_URL: pgServer.connectionString,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_STORAGE_PROVIDER: 's3',
      DIFFLAB_STORAGE_BUCKET: s3.bucket,
      DIFFLAB_STORAGE_REGION: s3.region,
      DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
      DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
      DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
      DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
    },
  })

  return {
    ctx,
    server,
    s3,
    alice,
    bob,
    personalAlice: personalAlice.organization,
    teamOrg: teamOrg.organization,
    otherOrg: otherOrg.organization,
  }
}

function authHeaders(orgId: string, userId: string): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    'x-difflab-org': orgId,
    'x-difflab-user': userId,
    'content-type': 'application/json',
  }
}

// Tests -----------------------------------------------------------------------
describe('given difflab-web in local mode', () => {
  it('when calling POST /api/workspaces/:key/sync/plan, then it returns 501', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'artifacts-sync', 'local-mode--501')
    activeCtx = ctx
    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const res = await fetch(`${server.apiUrl}/api/workspaces/DEMO/sync/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repoSlug: 'github.com--acme--demo', files: [] }),
    })

    // Assert
    expect(res.status).toBe(501)
  })
})

describe('given difflab-web in cloud mode with PGlite and the S3 emulator', () => {
  it('when uploading a personal plan via presigned PUT and calling /sync/commit, then it stores under users/<userUuid>/ and relocates to orgs/<orgUuid>/.../users/<userUuid>/ on transfer', async () => {
    // Arrange
    const { server, s3, alice, personalAlice, teamOrg, otherOrg } = await bootCloudSyncEnv(
      'personal-upload-commit-and-transfer',
    )
    const content = '# Alice Plan\n\n- **Status:** in progress\n\nBody.\n'
    const bytes = Buffer.from(content, 'utf8')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const repoSlug = 'github.com--difflab-io--proj1'

    // Act: /sync/plan -> presigned PUT -> /sync/commit
    const planRes = await fetch(`${server.apiUrl}/api/workspaces/PROJ1/sync/plan`, {
      method: 'POST',
      headers: authHeaders(personalAlice.id, alice.id),
      body: JSON.stringify({
        repoSlug,
        files: [
          {
            kind: 'plan',
            slug: '261205-alice-plan',
            relativePath: 'PLAN.md',
            sha256,
            sizeBytes: bytes.byteLength,
          },
        ],
      }),
    })
    expect(planRes.status).toBe(200)
    const planBody = (await planRes.json()) as {
      uploads: Array<{ url: string; headers: Record<string, string>; key: string }>
    }
    expect(planBody.uploads).toHaveLength(1)

    const putRes = await fetch(planBody.uploads[0]!.url, {
      method: 'PUT',
      headers: planBody.uploads[0]!.headers,
      body: bytes,
    })
    expect(putRes.status).toBe(200)

    const commitRes = await fetch(`${server.apiUrl}/api/workspaces/PROJ1/sync/commit`, {
      method: 'POST',
      headers: authHeaders(personalAlice.id, alice.id),
      body: JSON.stringify({
        repoSlug,
        artifacts: [
          {
            kind: 'plan',
            slug: '261205-alice-plan',
            title: 'Alice Plan',
            status: 'in progress',
            files: [{ relativePath: 'PLAN.md', sha256, sizeBytes: bytes.byteLength }],
          },
        ],
      }),
    })
    expect(commitRes.status).toBe(200)

    // Assert object exists under s3-store/users/<aliceUuid>/...
    const personalPath = join(
      s3.storeDir,
      'users',
      alice.id,
      'workspaces',
      'PROJ1',
      'repos',
      repoSlug,
      'plans',
      '261205-alice-plan',
      'PLAN.md',
    )
    expect(await lstatOrNull(personalPath)).not.toBeNull()

    // Assert cross-org isolation
    const otherRes = await fetch(`${server.apiUrl}/api/workspaces/PROJ1/artifacts`, {
      headers: authHeaders(otherOrg.id, alice.id),
    })
    expect(otherRes.status).toBe(404)

    // Act: transfer workspace from personal -> team org
    const transferRes = await fetch(`${server.apiUrl}/api/workspaces/PROJ1/transfer`, {
      method: 'POST',
      headers: authHeaders(personalAlice.id, alice.id),
      body: JSON.stringify({ targetOrganizationSlug: 'cloudvoyant' }),
    })
    expect(transferRes.status).toBe(200)

    // Assert object relocated to s3-store/orgs/<orgUuid>/workspaces/PROJ1/repos/<repoSlug>/users/<aliceUuid>/plans/...
    const orgPath = join(
      s3.storeDir,
      'orgs',
      teamOrg.id,
      'workspaces',
      'PROJ1',
      'repos',
      repoSlug,
      'users',
      alice.id,
      'plans',
      '261205-alice-plan',
      'PLAN.md',
    )
    expect(await lstatOrNull(orgPath)).not.toBeNull()
    expect(await lstatOrNull(personalPath)).toBeNull()
  })

  it('when calling /sync/commit before uploading the object, then it returns 409 without indexing', async () => {
    // Arrange
    const { server, alice, teamOrg } = await bootCloudSyncEnv('commit-missing-object--409')
    const hash = 'b'.repeat(64)

    // Act
    const res = await fetch(`${server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
      method: 'POST',
      headers: authHeaders(teamOrg.id, alice.id),
      body: JSON.stringify({
        repoSlug: 'github.com--difflab-io--difflab',
        artifacts: [
          {
            kind: 'plan',
            slug: '261205-missing',
            title: 'Missing',
            status: 'draft',
            files: [{ relativePath: 'PLAN.md', sha256: hash, sizeBytes: 10 }],
          },
        ],
      }),
    })

    // Assert
    expect(res.status).toBe(409)
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
