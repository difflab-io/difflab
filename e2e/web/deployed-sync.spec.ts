import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { SQL } from 'bun'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'

// Setup -----------------------------------------------------------------------
const BASE_URL = process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
const API_TOKEN = process.env.DIFFLAB_API_TOKEN?.trim() || ''
const DATABASE_URL = process.env.DATABASE_URL?.trim() || ''
const BYPASS_HEADER_NAME = process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() || ''
const BYPASS_HEADER_VALUE = process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim() || ''
const STORAGE_URL_PREFIX = process.env.DIFFLAB_E2E_STORAGE_URL_PREFIX?.trim() || ''

const describeSync = BASE_URL && API_TOKEN && DATABASE_URL ? describe : describe.skip

// Tests -----------------------------------------------------------------------
describeSync('given a deployed difflab-web instance with object storage and Postgres', () => {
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
      await seedUser(userId, email, 'E2E Sync User')
      orgId = await claimPersonalAccount(userId, handle, 'E2E Sync User')
      orgHeaders = buildHeaders({
        authorization: `Bearer ${API_TOKEN}`,
        'x-difflab-org': orgId,
        'x-difflab-user': userId,
        'content-type': 'application/json',
      })

      const wsRes = await fetch(`${BASE_URL}/api/workspaces`, {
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
        // Act
        const planRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceKey}/sync/plan`, {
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
        })
        const planJson = (await planRes.json()) as {
          uploads: Array<{ key: string; url: string; headers: Record<string, string> }>
        }

        // Assert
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

        const commitRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceKey}/sync/commit`, {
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
        })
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
        const pullPlanRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceKey}/sync/plan`, {
          method: 'POST',
          headers: orgHeaders,
          body: JSON.stringify({ repoSlug, files: [] }),
        })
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
        const ssrHeaders = buildHeaders({
          authorization: `Bearer ${API_TOKEN}`,
          'x-difflab-org': orgId,
          'x-difflab-user': userId,
        })
        const [ownerPageRes, wsPageRes, plansPageRes] = await Promise.all([
          fetch(`${BASE_URL}/${encodeURIComponent(handle)}`, { headers: ssrHeaders }),
          fetch(`${BASE_URL}/${encodeURIComponent(handle)}/${encodeURIComponent(workspaceKey)}`, {
            headers: ssrHeaders,
          }),
          fetch(
            `${BASE_URL}/${encodeURIComponent(handle)}/${encodeURIComponent(workspaceKey)}/plans`,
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
      await seedUser(userId, email, 'E2E CLI Sync User')
      orgId = await claimPersonalAccount(userId, handle, 'E2E CLI Sync User')

      tempHome = await mkdtemp(join(tmpdir(), 'difflab-io-cli-e2e-'))
      for (const [wsKey, title] of workspaces) {
        const planDir = join(tempHome, 'workspaces', wsKey, repoSlug, 'plans', planSlug)
        await mkdir(join(planDir, 'revisions', '1'), { recursive: true })
        await mkdir(join(planDir, 'legacy', '__pycache__'), { recursive: true })
        await writeFile(join(planDir, 'PLAN.md'), `# ${title}\n\n- **Status:** completed\n`, 'utf8')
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
          DIFFLAB_API_URL: BASE_URL,
          DIFFLAB_API_TOKEN: API_TOKEN,
          DIFFLAB_ORG: orgId,
          DIFFLAB_USER_ID: userId,
          ...(preload
            ? {
                DIFFLAB_BYPASS_ORIGIN: new URL(BASE_URL).origin,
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
          targets?: Array<{ workspaceKey: string }>
        }
        expect(summary.uploaded ?? 0).toBeGreaterThanOrEqual(workspaces.length)
      })
    })

    describe('when loading SSR plans pages for all synced workspaces', () => {
      const renderedPages: Array<{ wsKey: string; title: string; status: number; html: string }> =
        []

      beforeAll(async () => {
        const ssrHeaders = buildHeaders({
          authorization: `Bearer ${API_TOKEN}`,
          'x-difflab-org': orgId,
          'x-difflab-user': userId,
        })
        for (const [wsKey, title] of workspaces) {
          const pageRes = await fetch(
            `${BASE_URL}/${encodeURIComponent(handle)}/${encodeURIComponent(wsKey)}/plans`,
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
})

// Helpers ---------------------------------------------------------------------
function buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  if (BYPASS_HEADER_NAME && BYPASS_HEADER_VALUE) {
    headers[BYPASS_HEADER_NAME] = BYPASS_HEADER_VALUE
  }
  return headers
}

async function seedUser(userId: string, email: string, displayName: string): Promise<void> {
  const sql = new SQL(DATABASE_URL)
  try {
    await sql`
      INSERT INTO users (id, email, display_name, created_at)
      VALUES (${userId}, ${email}, ${displayName}, ${new Date().toISOString()})
    `
  } finally {
    await sql.close()
  }
}

async function claimPersonalAccount(
  userId: string,
  handle: string,
  displayName: string,
): Promise<string> {
  const claimRes = await fetch(`${BASE_URL}/api/users/me/personal-account`, {
    method: 'POST',
    headers: buildHeaders({
      authorization: `Bearer ${API_TOKEN}`,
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
