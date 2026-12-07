import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'sync-e2e-token'
const PERSONAL_REPO_SLUG = 'github.com--difflab-io--proj1'
const PLAN_SLUG = '261205-alice-plan'

// Tests -----------------------------------------------------------------------
describe('given a local-mode Difflab server', () => {
  let ctx: E2ETestContext
  let apiUrl: string

  beforeAll(async () => {
    ctx = await createE2EContext('web', 'artifacts-sync', 'local-mode--501')
    const server = await ctx.startApiServer({ mode: 'local' })
    apiUrl = server.apiUrl
  })

  it('when planning an artifact sync, then it reports sync is unsupported (501)', async () => {
    const res = await fetch(`${apiUrl}/api/workspaces/DEMO/sync/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repoSlug: 'github.com--acme--demo', files: [] }),
    })

    expect(res.status).toBe(501)
  })

  afterAll(async () => {
    await ctx?.cleanup()
  })
})

describe('given a cloud Difflab server with personal and organization workspaces', () => {
  let env: CloudSyncEnv

  beforeAll(async () => {
    env = await bootCloudSyncEnv('cloud-sync-lifecycle')
  })

  describe('when committing an artifact whose file was never uploaded', () => {
    it('then it rejects the commit with 409', async () => {
      const res = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.teamOrg.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: 'github.com--difflab-io--difflab',
          artifacts: [
            {
              kind: 'plan',
              slug: '261205-missing',
              title: 'Missing',
              status: 'draft',
              files: [{ relativePath: 'PLAN.md', sha256: 'b'.repeat(64), sizeBytes: 10 }],
            },
          ],
        }),
      })

      expect(res.status).toBe(409)
    })
  })

  describe('when a user uploads and commits a personal plan', () => {
    let uploadCount: number
    let putStatus: number
    let commitStatus: number

    beforeAll(async () => {
      const content = '# Alice Plan\n\n- **Status:** in progress\n\nBody.\n'
      const bytes = Buffer.from(content, 'utf8')
      const sha256 = createHash('sha256').update(bytes).digest('hex')

      const planRes = await fetch(`${env.server.apiUrl}/api/workspaces/PROJ1/sync/plan`, {
        method: 'POST',
        headers: authHeaders(env.personalAlice.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: PERSONAL_REPO_SLUG,
          files: [
            {
              kind: 'plan',
              slug: PLAN_SLUG,
              relativePath: 'PLAN.md',
              sha256,
              sizeBytes: bytes.byteLength,
            },
          ],
        }),
      })
      const planBody = (await planRes.json()) as {
        uploads: Array<{ url: string; headers: Record<string, string>; key: string }>
      }
      uploadCount = planBody.uploads.length

      const putRes = await fetch(planBody.uploads[0]!.url, {
        method: 'PUT',
        headers: planBody.uploads[0]!.headers,
        body: bytes,
      })
      putStatus = putRes.status

      const commitRes = await fetch(`${env.server.apiUrl}/api/workspaces/PROJ1/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.personalAlice.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: PERSONAL_REPO_SLUG,
          artifacts: [
            {
              kind: 'plan',
              slug: PLAN_SLUG,
              title: 'Alice Plan',
              status: 'in progress',
              files: [{ relativePath: 'PLAN.md', sha256, sizeBytes: bytes.byteLength }],
            },
          ],
        }),
      })
      commitStatus = commitRes.status
    })

    it('then the sync plan issues a presigned upload URL and accepts upload and commit', () => {
      expect(uploadCount).toBe(1)
      expect(putStatus).toBe(200)
      expect(commitStatus).toBe(200)
    })

    it('then the file is stored under the user personal storage prefix', async () => {
      const personalPath = join(
        env.s3.storeDir,
        'users',
        env.alice.id,
        'workspaces',
        'PROJ1',
        'repos',
        PERSONAL_REPO_SLUG,
        'plans',
        PLAN_SLUG,
        'PLAN.md',
      )

      expect(await lstatOrNull(personalPath)).not.toBeNull()
    })

    it('then another organization cannot access the workspace artifacts', async () => {
      const otherRes = await fetch(`${env.server.apiUrl}/api/workspaces/PROJ1/artifacts`, {
        headers: authHeaders(env.otherOrg.id, env.alice.id),
      })

      expect(otherRes.status).toBe(404)
    })
  })

  describe('given a synced personal workspace', () => {
    describe('when transferring the workspace to a team organization', () => {
      let transferStatus: number

      beforeAll(async () => {
        const transferRes = await fetch(`${env.server.apiUrl}/api/workspaces/PROJ1/transfer`, {
          method: 'POST',
          headers: authHeaders(env.personalAlice.id, env.alice.id),
          body: JSON.stringify({ targetOrganizationSlug: 'cloudvoyant' }),
        })
        transferStatus = transferRes.status
      })

      it('then the transfer succeeds', () => {
        expect(transferStatus).toBe(200)
      })

      it('then the artifact is relocated under the organization storage prefix', async () => {
        const orgPath = join(
          env.s3.storeDir,
          'orgs',
          env.teamOrg.id,
          'workspaces',
          'PROJ1',
          'repos',
          PERSONAL_REPO_SLUG,
          'users',
          env.alice.id,
          'plans',
          PLAN_SLUG,
          'PLAN.md',
        )

        expect(await lstatOrNull(orgPath)).not.toBeNull()
      })

      it('then the original personal storage object is removed', async () => {
        const personalPath = join(
          env.s3.storeDir,
          'users',
          env.alice.id,
          'workspaces',
          'PROJ1',
          'repos',
          PERSONAL_REPO_SLUG,
          'plans',
          PLAN_SLUG,
          'PLAN.md',
        )

        expect(await lstatOrNull(personalPath)).toBeNull()
      })
    })
  })

  // Cleanup -------------------------------------------------------------------
  afterAll(async () => {
    await env?.ctx.cleanup()
  })
})

// Helpers ---------------------------------------------------------------------
type CloudSyncEnv = Awaited<ReturnType<typeof bootCloudSyncEnv>>

async function bootCloudSyncEnv(label: string) {
  const ctx = await createE2EContext('web', 'artifacts-sync', label)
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
