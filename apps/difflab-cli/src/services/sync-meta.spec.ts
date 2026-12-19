import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DifflabClient } from 'difflab-client-ts'
import { TemplateService } from 'difflab-templates/service'
import { createTempDirectory } from 'utils/testx'
import { ArtifactSyncService } from './sync.js'
import type { WorkspaceService } from './workspace.js'

// Setup -----------------------------------------------------------------------
let tempDir: Awaited<ReturnType<typeof createTempDirectory>>
let uploadServer: ReturnType<typeof Bun.serve>
let prevDifflabHome: string | undefined

beforeEach(async () => {
  tempDir = await createTempDirectory('difflab-sync-meta-')
  prevDifflabHome = process.env.DIFFLAB_HOME
  process.env.DIFFLAB_HOME = join(tempDir.path, 'home')
  await mkdir(process.env.DIFFLAB_HOME, { recursive: true })
  uploadServer = Bun.serve({
    port: 0,
    fetch: () => new Response('', { status: 200 }),
  })
})

// Tests -----------------------------------------------------------------------
describe('ArtifactSyncService metadata parity', () => {
  describe('given scaffolded frontmatter artifacts and equivalent legacy Markdown-body artifacts', () => {
    it('when synced, then commit payloads carry identical titles and statuses across both formats', async () => {
      // Arrange
      const home = process.env.DIFFLAB_HOME!
      const repoRoot = join(home, 'workspaces', 'MAIN', 'github.com--difflab-io--difflab')
      await mkdir(repoRoot, { recursive: true })

      const templateService = new TemplateService({ home })
      const fmPlanPath = await templateService.scaffoldFromTemplate(
        'spec-driven-plan',
        repoRoot,
        'plans/261219-fm-plan',
        'PLAN.md',
      )
      const filledFmPlan = (await readFile(fmPlanPath, 'utf8'))
        .replace("'{{title}}'", 'Shared Artifact Metadata')
        .replace('status: draft', 'status: in progress')
        .replace("'{{branch}}'", 'feature/diff-386')
        .replace("'{{issue-or-none}}'", 'DIFF-386')
        .replace('# [Outcome to deliver]', '# Shared Artifact Metadata')
      await writeFile(fmPlanPath, filledFmPlan, 'utf8')

      const legacyPlanDir = join(repoRoot, 'plans', '261219-legacy-plan')
      await mkdir(legacyPlanDir, { recursive: true })
      await writeFile(
        join(legacyPlanDir, 'PLAN.md'),
        [
          '# Shared Artifact Metadata',
          '',
          '- **Status:** in progress',
          '- **Branch:** feature/diff-386',
        ].join('\n'),
        'utf8',
      )

      const fmFlowPath = await templateService.scaffoldFromTemplate(
        'flow-instance',
        repoRoot,
        'flows/261219-fm-flow',
        'FLOW.md',
      )
      const filledFmFlow = (await readFile(fmFlowPath, 'utf8'))
        .replace("'{{title}}'", "'Flow run: autospec'")
        .replace("'{{name}}'", 'autospec')
        .replace('status: in progress', 'status: completed')
        .replace('{{name}}', 'autospec')
      await writeFile(fmFlowPath, filledFmFlow, 'utf8')

      const legacyFlowDir = join(repoRoot, 'flows', '261219-legacy-flow')
      await mkdir(legacyFlowDir, { recursive: true })
      await writeFile(
        join(legacyFlowDir, 'FLOW.md'),
        ['# Flow run: autospec', '', '- **Status:** completed'].join('\n'),
        'utf8',
      )

      const committedArtifacts: Array<{
        kind: string
        slug: string
        title: string
        status: string | null
      }> = []

      const stubClient = {
        raw: {
          POST: async (
            path: string,
            init: { body: Record<string, unknown> },
          ): Promise<{ data: unknown; response: Response }> => {
            if (path === '/api/workspaces/{key}/sync/plan') {
              const files = init.body.files as Array<{
                kind: string
                slug: string
                relativePath: string
              }>
              return {
                data: {
                  uploads: files.map((f) => ({
                    kind: f.kind,
                    slug: f.slug,
                    relativePath: f.relativePath,
                    url: `http://127.0.0.1:${uploadServer.port}/${f.kind}/${f.slug}/${f.relativePath}`,
                    headers: { 'content-type': 'text/markdown' },
                  })),
                  downloads: [],
                  conflicts: [],
                  unchanged: [],
                },
                response: new Response(null, { status: 200 }),
              }
            }
            if (path === '/api/workspaces/{key}/sync/commit') {
              const artifacts = init.body.artifacts as typeof committedArtifacts
              committedArtifacts.push(...artifacts)
              return {
                data: { committed: artifacts.length },
                response: new Response(null, { status: 200 }),
              }
            }
            throw new Error(`Unexpected POST path: ${path}`)
          },
        },
        unwrap: <T>(res: { data: T }): T => res.data,
      } as unknown as DifflabClient

      const stubWorkspaces = {
        readLocalMetadata: async () => new Map([['MAIN', { key: 'MAIN', name: 'Main' }]]),
        discoverLocalTargets: async () => [
          {
            workspaceKey: 'MAIN',
            repoSlug: 'github.com--difflab-io--difflab',
            storeRoot: repoRoot,
            hasLocalDir: true,
          },
        ],
        listRemoteWorkspaces: async () =>
          new Map([
            [
              'MAIN',
              {
                id: 'ws-main',
                key: 'MAIN',
                name: 'Main',
                gitRemotes: [{ slug: 'github.com--difflab-io--difflab' }],
              },
            ],
          ]),
        mergeSyncTargets: (localTargets: unknown[]) => localTargets,
        ensureRemoteWorkspacesAndRepos: async () => ({
          workspacesCreated: [],
          workspacesToCreate: [],
        }),
      } as unknown as WorkspaceService

      const syncService = ArtifactSyncService.withOptions({
        client: stubClient,
        workspaces: stubWorkspaces,
      })

      // Act
      const result = await syncService.syncAll()

      // Assert
      expect(result.empty).toBe(false)
      const bySlug = new Map(committedArtifacts.map((item) => [item.slug, item]))
      expect(bySlug.get('261219-fm-plan')).toMatchObject({
        kind: 'plan',
        title: 'Shared Artifact Metadata',
        status: 'in progress',
      })
      expect(bySlug.get('261219-legacy-plan')).toMatchObject({
        kind: 'plan',
        title: 'Shared Artifact Metadata',
        status: 'in progress',
      })
      expect(bySlug.get('261219-fm-flow')).toMatchObject({
        kind: 'flow',
        title: 'Flow run: autospec',
        status: 'completed',
      })
      expect(bySlug.get('261219-legacy-flow')).toMatchObject({
        kind: 'flow',
        title: 'Flow run: autospec',
        status: 'completed',
      })
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  uploadServer.stop(true)
  if (prevDifflabHome === undefined) {
    delete process.env.DIFFLAB_HOME
  } else {
    process.env.DIFFLAB_HOME = prevDifflabHome
  }
  await tempDir.cleanup()
})
