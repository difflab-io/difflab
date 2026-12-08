import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'ui-plans-e2e-token'
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given difflab-web in local mode with a scaffolded plan on disk', () => {
  it('when fetching Plans SSR page, then it renders Active sidebar and sanitized PLAN.md content', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-plans', 'local-plans-ssr')
    activeCtx = ctx
    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
    await db.workspaces.createWorkspace('PLN1', 'Plans WS', [], {
      organizationId: 'local',
      userId: null,
    })
    await db.close()

    const planDir = join(
      ctx.difflabHome,
      'workspaces',
      'PLN1',
      'github.com--difflab-io--difflab',
      'plans',
      '261205-alpha',
    )
    await mkdir(planDir, { recursive: true })
    await writeFile(
      join(planDir, 'PLAN.md'),
      '# Alpha Feature Plan\n\n- **Status:** in progress\n\n<script>alert(1)</script>Safe prose.\n',
      'utf8',
    )

    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const res = await fetch(`${server.serverUrl}/sid/PLN1/plans`)
    const html = await res.text()

    // Assert
    expect(res.status).toBe(200)
    expect(html).toContain('Alpha Feature Plan')
    expect(html).toContain('Safe prose.')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('data-testid="inbox-list-toolbar"')
    expect(html).toContain('data-testid="inbox-content-toolbar"')
    expect(html).toContain('data-testid="toggle-inbox-list"')
    expect(html).toContain('data-testid="toggle-widget-sidebar"')
  })
})

describe('given difflab-web in cloud mode with synced plans from two users', () => {
  it('when fetching Plans SSR page, then it defaults to Mine and shows both users when author=all', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-plans', 'cloud-plans-mine-and-all')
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

    const aliceDoc = '# Alice Cloud Plan\n\n- **Status:** in progress\n\nAlice body.\n'
    const bobDoc = '# Bob Cloud Plan\n\n- **Status:** draft\n\nBob body.\n'
    const repoSlug = 'github.com--difflab-io--difflab'

    const seedPlan = async (userId: string, slug: string, title: string, doc: string) => {
      const bytes = Buffer.from(doc, 'utf8')
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const key = `orgs/${org.organization.id}/workspaces/DIFF/repos/${repoSlug}/users/${userId}/plans/${slug}/PLAN.md`
      await fetch(`${s3.endpoint}/${s3.bucket}/${key}`, { method: 'PUT', body: bytes })
      await db.artifacts.upsertArtifact({
        organizationId: org.organization.id,
        workspaceId: ws.id,
        workspaceKey: 'DIFF',
        repoSlug,
        kind: 'plan',
        slug,
        title,
        status: 'in progress',
        createdByUserId: userId,
        updatedByUserId: userId,
        files: [
          {
            relativePath: 'PLAN.md',
            sha256,
            sizeBytes: bytes.byteLength,
            updatedAt: new Date().toISOString(),
          },
        ],
      })
    }

    await seedPlan(alice.id, '261205-alice', 'Alice Cloud Plan', aliceDoc)
    await seedPlan(bob.id, '261205-bob', 'Bob Cloud Plan', bobDoc)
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
    const mineRes = await fetch(`${server.serverUrl}/cloudvoyant/DIFF/plans`, { headers })
    const mineHtml = await mineRes.text()
    const allRes = await fetch(`${server.serverUrl}/cloudvoyant/DIFF/plans?author=all`, { headers })
    const allHtml = await allRes.text()
    const filteredRes = await fetch(
      `${server.serverUrl}/cloudvoyant/DIFF/plans?author=all&repoFilter=${encodeURIComponent(repoSlug)}`,
      { headers },
    )
    const filteredHtml = await filteredRes.text()

    // Assert
    expect(mineRes.status).toBe(200)
    expect(mineHtml).toContain('Alice Cloud Plan')
    expect(mineHtml).toContain('Dec 5, 2026')
    expect(mineHtml).not.toContain('Bob Cloud Plan')
    expect(allRes.status).toBe(200)
    expect(allHtml).toContain('Alice Cloud Plan')
    expect(allHtml).toContain('Bob Cloud Plan')
    expect(filteredRes.status).toBe(200)
    expect(filteredHtml).toContain(
      `/cloudvoyant/DIFF/plans/261205-alice?author=all&amp;repoFilter=${encodeURIComponent(repoSlug)}&amp;repo=${encodeURIComponent(repoSlug)}`,
    )
    expect(filteredHtml).toContain(`author=mine&amp;repoFilter=${encodeURIComponent(repoSlug)}`)
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
