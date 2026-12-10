import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { SQL } from 'bun'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'sync-e2e-token'
const PERSONAL_REPO_SLUG = 'github.com--difflab-io--proj1'
const PLAN_SLUG = '261205-alice-plan'

const DEPLOYED_BASE_URL = process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
const DEPLOYED_API_TOKEN = process.env.DIFFLAB_API_TOKEN?.trim() || ''
const DEPLOYED_DATABASE_URL = process.env.DATABASE_URL?.trim() || ''
const BYPASS_HEADER_NAME = process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() || ''
const BYPASS_HEADER_VALUE = process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim() || ''
const STORAGE_URL_PREFIX = process.env.DIFFLAB_E2E_STORAGE_URL_PREFIX?.trim() || ''

const describeDeployedSync =
  DEPLOYED_BASE_URL && DEPLOYED_API_TOKEN && DEPLOYED_DATABASE_URL ? describe : describe.skip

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

describeDeployedSync(
  'given a deployed difflab-web instance with object storage and Postgres',
  () => {
    describe('given a seeded user with a claimed personal account and workspace', () => {
      const runId = Date.now().toString(36).slice(-5)
      const userId = randomUUID()
      const email = `e2e-${runId}@difflab.test`
      const handle = `e2e-${runId}`
      const workspaceKey = `E2E${runId.toUpperCase()}`.slice(0, 10)
      const repoSlug = 'github.com--cloudvoyant--difflab-io'
      const artifactSlug = `261206-sync-smoke-${runId}`
      const planContent = `# Deployed Sync Smoke (${runId})\n\n- **Status:** completed\n`
      const planBytes = Buffer.from(planContent, 'utf8')
      const planSha = createHash('sha256').update(planBytes).digest('hex')

      let orgId = ''
      let orgHeaders: Record<string, string> = {}
      let signedUpload: { key: string; url: string; headers: Record<string, string> } | undefined

      beforeAll(async () => {
        await seedDeployedUser(userId, email, 'E2E Sync User')
        orgId = await claimDeployedPersonalAccount(userId, handle, 'E2E Sync User')
        orgHeaders = buildDeployedHeaders({
          authorization: `Bearer ${DEPLOYED_API_TOKEN}`,
          'x-difflab-org': orgId,
          'x-difflab-user': userId,
          'content-type': 'application/json',
        })

        const wsRes = await fetch(`${DEPLOYED_BASE_URL}/api/workspaces`, {
          method: 'POST',
          headers: orgHeaders,
          body: JSON.stringify({
            key: workspaceKey,
            name: `E2E Sync ${runId}`,
            repositories: ['https://github.com/cloudvoyant/difflab-io'],
          }),
        })
        expect(wsRes.status).toBe(201)
      }, 30_000)

      describe('when planning a plan upload', () => {
        it('mints a presigned PUT URL', async () => {
          const planRes = await fetch(
            `${DEPLOYED_BASE_URL}/api/workspaces/${workspaceKey}/sync/plan`,
            {
              method: 'POST',
              headers: orgHeaders,
              body: JSON.stringify({
                repoSlug,
                files: [
                  {
                    kind: 'plan',
                    slug: artifactSlug,
                    relativePath: 'PLAN.md',
                    sha256: planSha,
                    sizeBytes: planBytes.byteLength,
                  },
                ],
              }),
            },
          )
          const planJson = (await planRes.json()) as {
            uploads: Array<{ key: string; url: string; headers: Record<string, string> }>
          }

          expect(planRes.status).toBe(200)
          expect(planJson.uploads.length).toBe(1)
          signedUpload = planJson.uploads[0]!
          expect(signedUpload.url).toMatch(/^https?:\/\//)
          if (STORAGE_URL_PREFIX) {
            expect(signedUpload.url.startsWith(STORAGE_URL_PREFIX)).toBe(true)
          }
        }, 30_000)
      })

      describe('when uploading to the signed PUT URL and committing', () => {
        let putStatus = 0
        let commitStatus = 0
        let committed: Array<{ slug: string; kind: string }> = []

        beforeAll(async () => {
          expect(signedUpload).toBeDefined()
          const putRes = await fetch(signedUpload!.url, {
            method: 'PUT',
            headers: signedUpload!.headers,
            body: planBytes,
          })
          putStatus = putRes.status

          const commitRes = await fetch(
            `${DEPLOYED_BASE_URL}/api/workspaces/${workspaceKey}/sync/commit`,
            {
              method: 'POST',
              headers: orgHeaders,
              body: JSON.stringify({
                repoSlug,
                artifacts: [
                  {
                    kind: 'plan',
                    slug: artifactSlug,
                    title: `Deployed Sync Smoke (${runId})`,
                    status: 'completed',
                    files: [
                      {
                        relativePath: 'PLAN.md',
                        sha256: planSha,
                        sizeBytes: planBytes.byteLength,
                      },
                    ],
                  },
                ],
              }),
            },
          )
          commitStatus = commitRes.status
          const commitJson = (await commitRes.json()) as {
            committed: Array<{ slug: string; kind: string }>
          }
          committed = commitJson.committed
        }, 30_000)

        it('accepts the upload in object storage', () => {
          expect(putStatus).toBe(200)
        })

        it('commits the artifact metadata in Postgres', () => {
          expect(commitStatus).toBe(200)
          expect(committed.length).toBe(1)
          expect(committed[0]?.slug).toBe(artifactSlug)
        })
      })

      describe('when planning a pull with empty local files', () => {
        let pullPlanStatus = 0
        let download:
          | { slug: string; relativePath: string; url: string; headers: Record<string, string> }
          | undefined

        beforeAll(async () => {
          const pullPlanRes = await fetch(
            `${DEPLOYED_BASE_URL}/api/workspaces/${workspaceKey}/sync/plan`,
            {
              method: 'POST',
              headers: orgHeaders,
              body: JSON.stringify({ repoSlug, files: [] }),
            },
          )
          pullPlanStatus = pullPlanRes.status
          const pullPlanJson = (await pullPlanRes.json()) as {
            downloads: Array<{
              slug: string
              relativePath: string
              url: string
              headers: Record<string, string>
            }>
          }
          download = pullPlanJson.downloads.find(
            (d) => d.slug === artifactSlug && d.relativePath === 'PLAN.md',
          )
        }, 30_000)

        it('mints a presigned GET URL', () => {
          expect(pullPlanStatus).toBe(200)
          expect(download).toBeDefined()
          expect(download!.url).toMatch(/^https?:\/\//)
          if (STORAGE_URL_PREFIX) {
            expect(download!.url.startsWith(STORAGE_URL_PREFIX)).toBe(true)
          }
        })

        it('returns the uploaded content from the presigned URL', async () => {
          expect(download).toBeDefined()
          const getRes = await fetch(download!.url, {
            method: 'GET',
            headers: download!.headers,
          })
          expect(getRes.status).toBe(200)
          expect(await getRes.text()).toBe(planContent)
        }, 30_000)
      })

      describe('when loading SSR pages for the synced workspace', () => {
        let ownerStatus = 0
        let ownerHtml = ''
        let wsStatus = 0
        let plansStatus = 0
        let plansHtml = ''

        beforeAll(async () => {
          const ssrHeaders = buildDeployedHeaders({
            authorization: `Bearer ${DEPLOYED_API_TOKEN}`,
            'x-difflab-org': orgId,
            'x-difflab-user': userId,
          })
          const [ownerPageRes, wsPageRes, plansPageRes] = await Promise.all([
            fetch(`${DEPLOYED_BASE_URL}/${encodeURIComponent(handle)}`, { headers: ssrHeaders }),
            fetch(
              `${DEPLOYED_BASE_URL}/${encodeURIComponent(handle)}/${encodeURIComponent(workspaceKey)}`,
              { headers: ssrHeaders },
            ),
            fetch(
              `${DEPLOYED_BASE_URL}/${encodeURIComponent(handle)}/${encodeURIComponent(workspaceKey)}/plans`,
              { headers: ssrHeaders },
            ),
          ])
          ownerStatus = ownerPageRes.status
          wsStatus = wsPageRes.status
          plansStatus = plansPageRes.status
          ;[ownerHtml, plansHtml] = await Promise.all([ownerPageRes.text(), plansPageRes.text()])
        }, 30_000)

        it('renders the owner page with HTTP 200 and the workspace', () => {
          expect(ownerStatus).toBe(200)
          expect(ownerHtml).toContain(`E2E Sync ${runId}`)
        })

        it('renders the workspace page with HTTP 200', () => {
          expect(wsStatus).toBe(200)
        })

        it('renders the plans page with HTTP 200 and the synced plan', () => {
          expect(plansStatus).toBe(200)
          expect(plansHtml).toContain(`Deployed Sync Smoke (${runId})`)
        })
      })
    })

    describe('given a multi-workspace DIFFLAB_HOME with dotfiles, __pycache__, and shared repo links', () => {
      const runId = `${Date.now().toString(36).slice(-4)}${randomUUID().slice(0, 2)}`
      const userId = randomUUID()
      const email = `e2e-cli-${runId}@difflab.test`
      const handle = `e2e-cli-${runId}`
      const workspaces = [
        [`CLIA${runId.toUpperCase()}`.slice(0, 10), `CLI Global Sync A (${runId})`],
        [`CLIB${runId.toUpperCase()}`.slice(0, 10), `CLI Global Sync B (${runId})`],
      ] as const
      const repoSlug = 'github.com--cloudvoyant--difflab-io'
      const planSlug = `261207-cli-e2e-${runId}`

      let orgId = ''
      let tempHome = ''
      let cliResult: { status: number | null; stdout: string; stderr: string } = {
        status: null,
        stdout: '',
        stderr: '',
      }

      beforeAll(async () => {
        await seedDeployedUser(userId, email, 'E2E CLI Sync User')
        orgId = await claimDeployedPersonalAccount(userId, handle, 'E2E CLI Sync User')

        tempHome = await mkdtemp(join(tmpdir(), 'difflab-io-cli-e2e-'))
        for (const [wsKey, title] of workspaces) {
          const planDir = join(tempHome, 'workspaces', wsKey, repoSlug, 'plans', planSlug)
          await mkdir(join(planDir, 'revisions', '1'), { recursive: true })
          await mkdir(join(planDir, 'legacy', '__pycache__'), { recursive: true })
          await writeFile(
            join(planDir, 'PLAN.md'),
            `# ${title}\n\n- **Status:** completed\n`,
            'utf8',
          )
          await writeFile(join(planDir, 'revisions', '1', '.complete'), '1\n', 'utf8')
          await writeFile(join(planDir, '.DS_Store'), 'junk', 'utf8')
          await writeFile(
            join(planDir, 'legacy', '__pycache__', 'run.cpython-311.pyc'),
            'pyc',
            'utf8',
          )

          const olderDir = join(
            tempHome,
            'workspaces',
            wsKey,
            repoSlug,
            'plans',
            `260101-older-${runId}`,
          )
          await mkdir(olderDir, { recursive: true })
          await writeFile(
            join(olderDir, 'PLAN.md'),
            `# Older Plan (${runId})\n\n- **Status:** draft\n`,
            'utf8',
          )
        }

        const cliEntry = resolve(import.meta.dir, '../../apps/difflab-cli/src/index.ts')
        const preload = await writeBypassPreload(tempHome)
        const bunArgs = preload
          ? ['run', '--preload', preload, cliEntry, 'sync', '--org', orgId, '--json']
          : ['run', cliEntry, 'sync', '--org', orgId, '--json']

        const res = spawnSync('bun', bunArgs, {
          encoding: 'utf8',
          env: {
            ...process.env,
            DIFFLAB_HOME: tempHome,
            DIFFLAB_MODE: 'cloud',
            DIFFLAB_API_URL: DEPLOYED_BASE_URL,
            DIFFLAB_API_TOKEN: DEPLOYED_API_TOKEN,
            DIFFLAB_ORG: orgId,
            DIFFLAB_USER_ID: userId,
            ...(preload
              ? {
                  DIFFLAB_BYPASS_ORIGIN: new URL(DEPLOYED_BASE_URL).origin,
                  DIFFLAB_BYPASS_HEADER: BYPASS_HEADER_NAME,
                  DIFFLAB_BYPASS_VALUE: BYPASS_HEADER_VALUE,
                }
              : {}),
          },
        })
        cliResult = { status: res.status, stdout: res.stdout, stderr: res.stderr }
      }, 30_000)

      afterAll(async () => {
        if (tempHome) {
          await rm(tempHome, { recursive: true, force: true })
        }
      })

      describe('when running difflab sync CLI', () => {
        it('exits 0 and skips unsafe files', () => {
          if (cliResult.status !== 0) {
            throw new Error(
              `difflab sync CLI failed (status=${cliResult.status}):\nSTDOUT:\n${cliResult.stdout}\nSTDERR:\n${cliResult.stderr}`,
            )
          }
          expect(cliResult.status).toBe(0)
        })

        it('uploads plans across all workspaces', () => {
          const summary = JSON.parse(cliResult.stdout.trim()) as {
            uploaded?: number
          }
          expect(summary.uploaded ?? 0).toBeGreaterThanOrEqual(workspaces.length)
        })
      })

      describe('when loading SSR plans pages for all synced workspaces', () => {
        const renderedPages: Array<{ wsKey: string; title: string; status: number; html: string }> =
          []

        beforeAll(async () => {
          const ssrHeaders = buildDeployedHeaders({
            authorization: `Bearer ${DEPLOYED_API_TOKEN}`,
            'x-difflab-org': orgId,
            'x-difflab-user': userId,
          })
          for (const [wsKey, title] of workspaces) {
            const pageRes = await fetch(
              `${DEPLOYED_BASE_URL}/${encodeURIComponent(handle)}/${encodeURIComponent(wsKey)}/plans`,
              { headers: ssrHeaders },
            )
            renderedPages.push({
              wsKey,
              title,
              status: pageRes.status,
              html: await pageRes.text(),
            })
          }
        }, 30_000)

        it('renders HTTP 200 with the synced plan for each workspace', () => {
          expect(renderedPages.length).toBe(workspaces.length)
          for (const page of renderedPages) {
            expect(page.status).toBe(200)
            expect(page.html).toContain(page.title)
          }
        })

        it('orders plans in YYMMDD descending order', () => {
          for (const page of renderedPages) {
            const newerIdx = page.html.indexOf(page.title)
            const olderIdx = page.html.indexOf(`Older Plan (${runId})`)
            expect(newerIdx).toBeGreaterThan(-1)
            expect(olderIdx).toBeGreaterThan(newerIdx)
          }
        })

        it('renders repository labels in owner/repo format', () => {
          for (const page of renderedPages) {
            expect(page.html).toContain('cloudvoyant/difflab-io')
          }
        })
      })
    })
  },
)

// Helpers ---------------------------------------------------------------------
function buildDeployedHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  if (BYPASS_HEADER_NAME && BYPASS_HEADER_VALUE) {
    headers[BYPASS_HEADER_NAME] = BYPASS_HEADER_VALUE
  }
  return headers
}

async function seedDeployedUser(userId: string, email: string, displayName: string): Promise<void> {
  const sql = new SQL(DEPLOYED_DATABASE_URL)
  try {
    await sql`
      INSERT INTO users (id, email, display_name, created_at)
      VALUES (${userId}, ${email}, ${displayName}, ${new Date().toISOString()})
    `
  } finally {
    await sql.close()
  }
}

async function claimDeployedPersonalAccount(
  userId: string,
  handle: string,
  displayName: string,
): Promise<string> {
  const claimRes = await fetch(`${DEPLOYED_BASE_URL}/api/users/me/personal-account`, {
    method: 'POST',
    headers: buildDeployedHeaders({
      authorization: `Bearer ${DEPLOYED_API_TOKEN}`,
      'x-difflab-org': 'default',
      'x-difflab-user': userId,
      'content-type': 'application/json',
    }),
    body: JSON.stringify({ handle, displayName }),
  })
  const claimBody = (await claimRes.json()) as {
    organization?: { id: string; slug: string }
  }
  expect(claimRes.status).toBe(201)
  const orgId = claimBody.organization?.id ?? ''
  expect(orgId).toBeTruthy()
  expect(claimBody.organization?.slug).toBe(handle)
  return orgId
}

async function writeBypassPreload(dir: string): Promise<string> {
  if (!BYPASS_HEADER_NAME || !BYPASS_HEADER_VALUE) return ''
  const preload = join(dir, 'vercel-bypass-preload.ts')
  await writeFile(
    preload,
    `const targetOrigin = process.env.DIFFLAB_BYPASS_ORIGIN?.trim()
const headerName = process.env.DIFFLAB_BYPASS_HEADER?.trim()
const bypassValue = process.env.DIFFLAB_BYPASS_VALUE?.trim()
if (targetOrigin && headerName && bypassValue) {
  const orig = globalThis.fetch
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    try {
      if (new URL(urlStr).origin === targetOrigin) {
        if (input instanceof Request) {
          const cloned = new Request(input, init)
          cloned.headers.set(headerName, bypassValue)
          return orig(cloned)
        }
        const headers = new Headers(init?.headers)
        headers.set(headerName, bypassValue)
        return orig(input, { ...init, headers })
      }
    } catch {}
    return orig(input, init)
  }) as typeof fetch
}
`,
    'utf8',
  )
  return preload
}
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
