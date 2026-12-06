import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'ui-reviews-e2e-token'
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given difflab-web in local mode with a scaffolded review on disk', () => {
  it('when fetching Reviews SSR page, then it renders REVIEW.md and rubric.yaml', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-reviews', 'local-reviews-ssr')
    activeCtx = ctx
    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
    await db.workspaces.createWorkspace('REV1', 'Reviews WS', [], {
      organizationId: 'local',
      userId: null,
    })
    await db.close()

    const reviewDir = join(
      ctx.difflabHome,
      'workspaces',
      'REV1',
      'github.com--difflab-io--difflab',
      'reviews',
      '261205-auth-review',
    )
    await mkdir(reviewDir, { recursive: true })
    await writeFile(
      join(reviewDir, 'REVIEW.md'),
      '# Auth Code Review\n\n- **Status:** open\n\nLooks solid.\n',
      'utf8',
    )
    await writeFile(join(reviewDir, 'rubric.yaml'), 'criteria:\n  - security\n', 'utf8')

    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const res = await fetch(`${server.serverUrl}/sid/REV1/reviews`)
    const html = await res.text()

    // Assert
    expect(res.status).toBe(200)
    expect(html).toContain('Auth Code Review')
    expect(html).toContain('criteria:')
  })
})

describe('given difflab-web in cloud mode with synced reviews from two users', () => {
  it('when fetching Reviews SSR page without a filter, then it defaults to Mine and shows both users with author=all', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-reviews', 'cloud-reviews-default-all')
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
    const org = await db.organizations.createOrganization({
      slug: 'cloudvoyant',
      name: 'Cloudvoyant',
      ownerUserId: alice.id,
    })
    await db.organizations.upsertMember({
      organizationId: org.organization.id,
      userId: bob.id,
      role: 'member',
    })
    const ws = await db.workspaces.createWorkspace('DIFF', 'Difflab', [], {
      organizationId: org.organization.id,
      userId: alice.id,
    })

    const repoSlug = 'github.com--difflab-io--difflab'
    const seedReview = async (userId: string, slug: string, title: string) => {
      const bytes = Buffer.from(`# ${title}\n\n- **Status:** open\n`, 'utf8')
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const key = `orgs/${org.organization.id}/workspaces/DIFF/repos/${repoSlug}/users/${userId}/reviews/${slug}/REVIEW.md`
      await fetch(`${s3.endpoint}/${s3.bucket}/${key}`, { method: 'PUT', body: bytes })
      await db.artifacts.upsertArtifact({
        organizationId: org.organization.id,
        workspaceId: ws.id,
        workspaceKey: 'DIFF',
        repoSlug,
        kind: 'review',
        slug,
        title,
        status: 'open',
        createdByUserId: userId,
        updatedByUserId: userId,
        files: [
          {
            relativePath: 'REVIEW.md',
            sha256,
            sizeBytes: bytes.byteLength,
            updatedAt: new Date().toISOString(),
          },
        ],
      })
    }

    await seedReview(alice.id, '261205-alice-rev', 'Alice Security Review')
    await seedReview(bob.id, '261205-bob-rev', 'Bob Perf Review')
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

    const headers = {
      authorization: `Bearer ${TOKEN}`,
      'x-difflab-org': org.organization.id,
      'x-difflab-user': alice.id,
    }

    // Act
    const defaultRes = await fetch(`${server.serverUrl}/cloudvoyant/DIFF/reviews`, { headers })
    const defaultHtml = await defaultRes.text()
    const allRes = await fetch(`${server.serverUrl}/cloudvoyant/DIFF/reviews?author=all`, {
      headers,
    })
    const allHtml = await allRes.text()

    // Assert
    expect(defaultRes.status).toBe(200)
    expect(defaultHtml).toContain('Alice Security Review')
    expect(defaultHtml).not.toContain('Bob Perf Review')
    expect(allRes.status).toBe(200)
    expect(allHtml).toContain('Alice Security Review')
    expect(allHtml).toContain('Bob Perf Review')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
