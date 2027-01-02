import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { DifflabClient } from 'difflab-client-ts'
import { lstatOrNull } from 'utils/fsx'
import type { ILogLayer } from 'utils/logx'
import { createTempDirectory } from 'utils/testx'
import { DifflabError } from '../errors.js'
import { ArtifactSyncService, type SyncAllResult } from './sync.js'
import type { SyncTarget, WorkspaceService } from './workspace.js'

// Setup -----------------------------------------------------------------------
type PlannedDownload = {
  kind: 'plan' | 'flow' | 'review' | 'explore' | 'blame' | 'rootcause' | 'batch'
  slug: string
  relativePath: string
  url: string
  headers: Record<string, string>
}

type WarningRecord = {
  metadata: Record<string, unknown>
  message: string
}

let tempDir: Awaited<ReturnType<typeof createTempDirectory>>
let blobServer: ReturnType<typeof Bun.serve>
let blobResponses: Map<string, { status: number; body?: string }>
let prevDifflabHome: string | undefined

beforeEach(async () => {
  tempDir = await createTempDirectory('difflab-sync-404-')
  prevDifflabHome = process.env.DIFFLAB_HOME
  process.env.DIFFLAB_HOME = join(tempDir.path, 'home')
  await mkdir(process.env.DIFFLAB_HOME, { recursive: true })
  blobResponses = new Map()
  blobServer = Bun.serve({
    port: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname
      if (req.method === 'PUT') {
        return new Response('', { status: 200 })
      }
      const configured = blobResponses.get(path)
      if (!configured) {
        return new Response('Not Found', { status: 404 })
      }
      return new Response(configured.body ?? '', { status: configured.status })
    },
  })
})

// Tests -----------------------------------------------------------------------
describe('ArtifactSyncService missing remote artifact handling', () => {
  describe('given a multi-repo sync where one remote download returns HTTP 404', () => {
    let repoOneRoot: string
    let repoTwoRoot: string
    let warnings: WarningRecord[]
    let committedTargets: string[]
    let firstResult: SyncAllResult
    let secondResult: SyncAllResult
    let syncService: ArtifactSyncService

    beforeEach(async () => {
      const home = process.env.DIFFLAB_HOME!
      repoOneRoot = join(home, 'workspaces', 'MAIN', 'github.com--difflab-io--one')
      repoTwoRoot = join(home, 'workspaces', 'MAIN', 'github.com--difflab-io--two')
      await mkdir(join(repoOneRoot, 'plans', '261221-local-plan'), { recursive: true })
      await writeFile(
        join(repoOneRoot, 'plans', '261221-local-plan', 'PLAN.md'),
        '# Local Plan\n\n- **Status:** draft\n',
        'utf8',
      )

      const flowBody = '# Flow run: autoreview\n\n- **Status:** completed\n'
      const repoTwoPlanBody = '# Repo Two Plan\n\n- **Status:** active\n'
      blobResponses.set('/repo-one/flow/261221-autoreview-9f97ae33/logs.txt', { status: 404 })
      blobResponses.set('/repo-one/flow/261221-autoreview-9f97ae33/FLOW.md', {
        status: 200,
        body: flowBody,
      })
      blobResponses.set('/repo-two/plan/261221-repo-two/PLAN.md', {
        status: 200,
        body: repoTwoPlanBody,
      })

      warnings = []
      committedTargets = []
      const targets: SyncTarget[] = [
        {
          workspaceKey: 'MAIN',
          repoSlug: 'github.com--difflab-io--one',
          storeRoot: repoOneRoot,
          hasLocalDir: true,
        },
        {
          workspaceKey: 'MAIN',
          repoSlug: 'github.com--difflab-io--two',
          storeRoot: repoTwoRoot,
          hasLocalDir: false,
        },
      ]

      const flowSha = sha256(flowBody)
      const repoTwoSha = sha256(repoTwoPlanBody)
      const baseUrl = `http://127.0.0.1:${blobServer.port}`

      const client = createStubClient({
        plan: (repoSlug, files) => {
          const byId = new Map(files.map((f) => [`${f.kind}/${f.slug}/${f.relativePath}`, f]))
          if (repoSlug === 'github.com--difflab-io--one') {
            const uploads = committedTargets.includes(repoSlug)
              ? []
              : files
                  .filter((f) => f.slug === '261221-local-plan')
                  .map((f) => ({
                    kind: f.kind,
                    slug: f.slug,
                    relativePath: f.relativePath,
                    url: `${baseUrl}/upload/${f.kind}/${f.slug}/${f.relativePath}`,
                    headers: { 'content-type': 'text/markdown' },
                  }))
            const unchanged: string[] = []
            if (committedTargets.includes(repoSlug) && byId.has('plan/261221-local-plan/PLAN.md')) {
              unchanged.push('plan/261221-local-plan/PLAN.md')
            }
            const downloads: PlannedDownload[] = [
              {
                kind: 'flow',
                slug: '261221-autoreview-9f97ae33',
                relativePath: 'logs.txt',
                url: `${baseUrl}/repo-one/flow/261221-autoreview-9f97ae33/logs.txt`,
                headers: {},
              },
            ]
            const existingFlow = byId.get('flow/261221-autoreview-9f97ae33/FLOW.md')
            if (existingFlow?.sha256 === flowSha) {
              unchanged.push('flow/261221-autoreview-9f97ae33/FLOW.md')
            } else {
              downloads.push({
                kind: 'flow',
                slug: '261221-autoreview-9f97ae33',
                relativePath: 'FLOW.md',
                url: `${baseUrl}/repo-one/flow/261221-autoreview-9f97ae33/FLOW.md`,
                headers: {},
              })
            }
            return { uploads, downloads, conflicts: [], unchanged }
          }

          const existingRepoTwo = byId.get('plan/261221-repo-two/PLAN.md')
          return {
            uploads: [],
            downloads:
              existingRepoTwo?.sha256 === repoTwoSha
                ? []
                : [
                    {
                      kind: 'plan',
                      slug: '261221-repo-two',
                      relativePath: 'PLAN.md',
                      url: `${baseUrl}/repo-two/plan/261221-repo-two/PLAN.md`,
                      headers: {},
                    },
                  ],
            conflicts: [],
            unchanged:
              existingRepoTwo?.sha256 === repoTwoSha ? ['plan/261221-repo-two/PLAN.md'] : [],
          }
        },
        onCommit: (repoSlug) => {
          committedTargets.push(repoSlug)
        },
      })

      syncService = ArtifactSyncService.withOptions({
        client,
        workspaces: createStubWorkspaces(targets),
        logger: createCapturingLogger(warnings),
      })

      // Act
      firstResult = await syncService.syncAll()
      targets[1] = { ...targets[1]!, hasLocalDir: true }
      secondResult = await syncService.syncAll()
    })

    it('when syncing the first time, then it skips the missing blob and finishes all repositories', () => {
      // Assert
      expect(firstResult.empty).toBe(false)
      if (firstResult.empty || firstResult.dryRun) throw new Error('Expected live sync result')
      expect(firstResult.uploaded).toBe(1)
      expect(firstResult.downloaded).toBe(2)
      expect(firstResult.skipped).toBe(1)
      expect(firstResult.targets[0]).toMatchObject({
        repoSlug: 'github.com--difflab-io--one',
        uploaded: 1,
        downloaded: 1,
        skipped: 1,
      })
      expect(firstResult.targets[1]).toMatchObject({
        repoSlug: 'github.com--difflab-io--two',
        uploaded: 0,
        downloaded: 1,
        skipped: 0,
      })
    })

    it('when skipping a 404 download, then it logs a structured warning identifying the missing artifact', () => {
      // Assert
      expect(warnings.length).toBeGreaterThanOrEqual(1)
      expect(warnings[0]?.message).toContain('flow/261221-autoreview-9f97ae33/logs.txt')
      expect(warnings[0]?.message).toContain('HTTP 404')
      expect(warnings[0]?.metadata).toMatchObject({
        workspace_key: 'MAIN',
        repo_slug: 'github.com--difflab-io--one',
        artifact_file: 'flow/261221-autoreview-9f97ae33/logs.txt',
        status: 404,
      })
    })

    it('when skipping a 404 download, then it writes intact files and keeps the missing file out of disk and manifest', async () => {
      // Assert
      const missingPath = join(repoOneRoot, 'flows', '261221-autoreview-9f97ae33', 'logs.txt')
      const intactFlowPath = join(repoOneRoot, 'flows', '261221-autoreview-9f97ae33', 'FLOW.md')
      const repoTwoPlanPath = join(repoTwoRoot, 'plans', '261221-repo-two', 'PLAN.md')
      const manifestOne = JSON.parse(
        await readFile(join(repoOneRoot, '.sync-manifest.json'), 'utf8'),
      ) as Record<string, string>

      expect(await lstatOrNull(missingPath)).toBeNull()
      expect(await readFile(intactFlowPath, 'utf8')).toContain('# Flow run: autoreview')
      expect(await readFile(repoTwoPlanPath, 'utf8')).toContain('# Repo Two Plan')
      expect(manifestOne['flow/261221-autoreview-9f97ae33/logs.txt']).toBeUndefined()
      expect(manifestOne['flow/261221-autoreview-9f97ae33/FLOW.md']).toBeDefined()
      expect(manifestOne['plan/261221-local-plan/PLAN.md']).toBeDefined()
    })

    it('when syncing a second time, then previously synced files remain unchanged and the missing file does not block sync', () => {
      // Assert
      expect(secondResult.empty).toBe(false)
      if (secondResult.empty || secondResult.dryRun) throw new Error('Expected live sync result')
      expect(secondResult.uploaded).toBe(0)
      expect(secondResult.downloaded).toBe(0)
      expect(secondResult.skipped).toBe(1)
      expect(secondResult.unchanged).toBe(3)
    })
  })

  describe('given a local file with an existing manifest base hash and a 404 remote download', () => {
    it('when syncing with prefer remote, then it preserves the local file content and prior manifest base hash', async () => {
      // Arrange
      const home = process.env.DIFFLAB_HOME!
      const repoRoot = join(home, 'workspaces', 'MAIN', 'github.com--difflab-io--one')
      const planPath = join(repoRoot, 'plans', '261221-existing', 'PLAN.md')
      const localContent = '# Existing Plan\n\nLocal edit.\n'
      const originalBaseHash = sha256('# Existing Plan\n\nOriginal synced version.\n')
      await mkdir(join(repoRoot, 'plans', '261221-existing'), { recursive: true })
      await writeFile(planPath, localContent, 'utf8')
      await writeFile(
        join(repoRoot, '.sync-manifest.json'),
        JSON.stringify({ 'plan/261221-existing/PLAN.md': originalBaseHash }),
        'utf8',
      )

      blobResponses.set('/missing-update/PLAN.md', { status: 404 })
      const warnings: WarningRecord[] = []
      const target: SyncTarget = {
        workspaceKey: 'MAIN',
        repoSlug: 'github.com--difflab-io--one',
        storeRoot: repoRoot,
        hasLocalDir: true,
      }
      const syncService = ArtifactSyncService.withOptions({
        client: createStubClient({
          plan: () => ({
            uploads: [],
            downloads: [
              {
                kind: 'plan',
                slug: '261221-existing',
                relativePath: 'PLAN.md',
                url: `http://127.0.0.1:${blobServer.port}/missing-update/PLAN.md`,
                headers: {},
              },
            ],
            conflicts: [],
            unchanged: [],
          }),
        }),
        workspaces: createStubWorkspaces([target]),
        logger: createCapturingLogger(warnings),
      })

      // Act
      const result = await syncService.syncAll({ prefer: 'remote' })

      // Assert
      expect(result.empty).toBe(false)
      if (result.empty || result.dryRun) throw new Error('Expected live sync result')
      expect(result.downloaded).toBe(0)
      expect(result.skipped).toBe(1)
      expect(await readFile(planPath, 'utf8')).toBe(localContent)
      const manifest = JSON.parse(
        await readFile(join(repoRoot, '.sync-manifest.json'), 'utf8'),
      ) as Record<string, string>
      expect(manifest['plan/261221-existing/PLAN.md']).toBe(originalBaseHash)
      expect(warnings).toHaveLength(1)
    })
  })

  describe('given a remote-only repository whose planned downloads all return HTTP 404', () => {
    it('when syncing, then it skips the missing file without creating an empty local store directory', async () => {
      // Arrange
      const home = process.env.DIFFLAB_HOME!
      const repoRoot = join(home, 'workspaces', 'MAIN', 'github.com--difflab-io--remote-only')
      blobResponses.set('/remote-only/PLAN.md', { status: 404 })
      const warnings: WarningRecord[] = []
      const syncService = ArtifactSyncService.withOptions({
        client: createStubClient({
          plan: () => ({
            uploads: [],
            downloads: [
              {
                kind: 'plan',
                slug: '261221-ghost',
                relativePath: 'PLAN.md',
                url: `http://127.0.0.1:${blobServer.port}/remote-only/PLAN.md`,
                headers: {},
              },
            ],
            conflicts: [],
            unchanged: [],
          }),
        }),
        workspaces: createStubWorkspaces([
          {
            workspaceKey: 'MAIN',
            repoSlug: 'github.com--difflab-io--remote-only',
            storeRoot: repoRoot,
            hasLocalDir: false,
          },
        ]),
        logger: createCapturingLogger(warnings),
      })

      // Act
      const result = await syncService.syncAll()

      // Assert
      expect(result.empty).toBe(false)
      if (result.empty || result.dryRun) throw new Error('Expected live sync result')
      expect(result.downloaded).toBe(0)
      expect(result.skipped).toBe(1)
      expect(await lstatOrNull(repoRoot)).toBeNull()
      expect(warnings).toHaveLength(1)
    })
  })

  describe('given a remote download returning an auth or server failure', () => {
    for (const status of [401, 403, 500] as const) {
      it(`when downloading returns HTTP ${status}, then syncAll throws DifflabError instead of skipping`, async () => {
        // Arrange
        const home = process.env.DIFFLAB_HOME!
        const repoRoot = join(home, 'workspaces', 'MAIN', `github.com--difflab-io--err-${status}`)
        const path = `/error-${status}/PLAN.md`
        blobResponses.set(path, { status })
        const warnings: WarningRecord[] = []
        const syncService = ArtifactSyncService.withOptions({
          client: createStubClient({
            plan: () => ({
              uploads: [],
              downloads: [
                {
                  kind: 'plan',
                  slug: '261221-failing',
                  relativePath: 'PLAN.md',
                  url: `http://127.0.0.1:${blobServer.port}${path}`,
                  headers: {},
                },
              ],
              conflicts: [],
              unchanged: [],
            }),
          }),
          workspaces: createStubWorkspaces([
            {
              workspaceKey: 'MAIN',
              repoSlug: `github.com--difflab-io--err-${status}`,
              storeRoot: repoRoot,
              hasLocalDir: false,
            },
          ]),
          logger: createCapturingLogger(warnings),
        })

        // Act & Assert
        await expect(syncService.syncAll()).rejects.toThrow(DifflabError)
        await expect(syncService.syncAll()).rejects.toThrow(
          `Failed to download plan/261221-failing/PLAN.md: HTTP ${status}`,
        )
        expect(warnings).toHaveLength(0)
      })
    }
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  blobServer.stop(true)
  if (prevDifflabHome === undefined) {
    delete process.env.DIFFLAB_HOME
  } else {
    process.env.DIFFLAB_HOME = prevDifflabHome
  }
  await tempDir.cleanup()
})

// Helpers ---------------------------------------------------------------------
function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

function createCapturingLogger(warnings: WarningRecord[]): ILogLayer {
  const build = (metadata: Record<string, unknown> = {}): ILogLayer =>
    ({
      withMetadata(next: Record<string, unknown>) {
        return build({ ...metadata, ...next })
      },
      warn(message: string) {
        warnings.push({ metadata, message })
      },
      info() {},
      debug() {},
      error() {},
    }) as unknown as ILogLayer
  return build()
}

function createStubClient(handlers: {
  plan: (
    repoSlug: string,
    files: Array<{
      kind: PlannedDownload['kind']
      slug: string
      relativePath: string
      sha256: string
      baseSha256?: string
    }>,
  ) => {
    uploads: Array<{
      kind: PlannedDownload['kind']
      slug: string
      relativePath: string
      url: string
      headers: Record<string, string>
    }>
    downloads: PlannedDownload[]
    conflicts: Array<{
      kind: PlannedDownload['kind']
      slug: string
      relativePath: string
      localSha256: string
      remoteSha256: string
    }>
    unchanged: string[]
  }
  onCommit?: (repoSlug: string) => void
}): DifflabClient {
  return {
    raw: {
      POST: async (
        path: string,
        init: { body: Record<string, unknown> },
      ): Promise<{ data: unknown; response: Response }> => {
        if (path === '/api/workspaces/{key}/sync/plan') {
          const repoSlug = init.body.repoSlug as string
          const files = init.body.files as Array<{
            kind: PlannedDownload['kind']
            slug: string
            relativePath: string
            sha256: string
            baseSha256?: string
          }>
          return {
            data: handlers.plan(repoSlug, files),
            response: new Response(null, { status: 200 }),
          }
        }
        if (path === '/api/workspaces/{key}/sync/commit') {
          handlers.onCommit?.(init.body.repoSlug as string)
          return {
            data: { committed: [], acceptedFlowRunIds: [] },
            response: new Response(null, { status: 200 }),
          }
        }
        throw new Error(`Unexpected POST path: ${path}`)
      },
    },
    unwrap: <T>(res: { data: T }): T => res.data,
  } as unknown as DifflabClient
}

function createStubWorkspaces(targets: SyncTarget[]): WorkspaceService {
  return {
    readLocalMetadata: async () => new Map([['MAIN', { key: 'MAIN', name: 'Main' }]]),
    discoverLocalTargets: async () => targets.filter((t) => t.hasLocalDir),
    listRemoteWorkspaces: async () =>
      new Map([
        [
          'MAIN',
          {
            id: 'ws-main',
            key: 'MAIN',
            name: 'Main',
            gitRemotes: targets.map((t) => ({ slug: t.repoSlug })),
          },
        ],
      ]),
    mergeSyncTargets: () => targets,
    ensureRemoteWorkspacesAndRepos: async () => ({
      workspacesCreated: [],
      workspacesToCreate: [],
    }),
  } as unknown as WorkspaceService
}
