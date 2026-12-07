import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DifflabApiError, type DifflabClient } from 'difflab-client-ts'
import { workspaceKeySchema } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { createAppLogger } from 'utils/logx'

// Types -----------------------------------------------------------------------
/** A workspace/repository pair targeted for artifact sync. */
export type SyncTarget = {
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly storeRoot: string
  readonly hasLocalDir: boolean
}

/** Local SQLite workspace metadata used when provisioning missing remote workspaces. */
export type LocalWorkspaceMeta = {
  readonly name: string
  readonly remoteUrlsBySlug: Map<string, string>
}

/** Minimal remote workspace shape returned by `GET /api/workspaces`. */
export type RemoteWorkspaceRecord = {
  readonly key: string
  readonly gitRemotes: ReadonlyArray<{ readonly slug: string }>
}

/** Minimal logger interface injected into CLI services. */
export type WorkspaceLogger = {
  info(message: string): void
  warn(message: string): void
}

/** Options for `WorkspaceService`. */
export type WorkspaceServiceOptions = {
  readonly client: DifflabClient
  readonly stateRoot: string
  readonly workspacesRoot: string
  readonly logger?: WorkspaceLogger
}

/** Result of provisioning missing remote workspaces and linking missing repositories. */
export type ProvisionRemoteWorkspacesResult = {
  readonly workspacesCreated: string[]
  readonly workspacesToCreate: string[]
}

// API -------------------------------------------------------------------------
/** Service coordinating local workspace discovery and remote workspace/repository provisioning. */
export class WorkspaceService {
  private readonly client: DifflabClient
  private readonly stateRoot: string
  private readonly workspacesRoot: string
  private readonly logger: WorkspaceLogger

  /** Construct a `WorkspaceService` with injected API client, local store roots, and logger. */
  constructor(options: WorkspaceServiceOptions) {
    this.client = options.client
    this.stateRoot = options.stateRoot
    this.workspacesRoot = options.workspacesRoot
    this.logger = options.logger ?? createAppLogger('difflab-cli.workspace')
  }

  /** Create a `WorkspaceService` instance with explicit options. */
  static withOptions(options: WorkspaceServiceOptions): WorkspaceService {
    return new WorkspaceService(options)
  }

  /** Read optional local SQLite workspace names and remote URL mappings. */
  async readLocalMetadata(): Promise<Map<string, LocalWorkspaceMeta>> {
    const meta = new Map<string, LocalWorkspaceMeta>()
    const dbPath = join(this.stateRoot, 'local.sqlite')
    const dbStat = await lstatOrNull(dbPath)
    if (!dbStat?.isFile()) return meta

    let db: DifflabDb | null = null
    try {
      db = await DifflabDb.open({ mode: 'local', stateDir: this.stateRoot })
      const workspaces = await db.workspaces.listWorkspaces({
        organizationId: 'local',
        userId: null,
      })
      for (const ws of workspaces) {
        const remoteUrlsBySlug = new Map<string, string>()
        for (const remote of ws.gitRemotes) {
          remoteUrlsBySlug.set(remote.slug, remote.remoteUrl)
        }
        meta.set(ws.key, { name: ws.name, remoteUrlsBySlug })
      }
    } catch {
      // Local SQLite metadata is optional; fall back to directory names and inferred URLs.
    } finally {
      if (db) await db.close().catch(() => undefined)
    }
    return meta
  }

  /** Discover all `<workspaceKey>/<repoSlug>` directories under the local workspaces store. */
  async discoverLocalTargets(): Promise<SyncTarget[]> {
    const rootStat = await lstatOrNull(this.workspacesRoot)
    if (!rootStat?.isDirectory()) return []

    const results: SyncTarget[] = []
    const workspaceEntries = await readdir(this.workspacesRoot, { withFileTypes: true })
    for (const wsEntry of workspaceEntries) {
      if (!wsEntry.isDirectory() || wsEntry.name.startsWith('.')) continue
      const parsedKey = workspaceKeySchema.safeParse(wsEntry.name)
      if (!parsedKey.success) continue
      const workspaceKey = parsedKey.data
      const wsDir = join(this.workspacesRoot, wsEntry.name)
      const repoEntries = await readdir(wsDir, { withFileTypes: true })
      for (const repoEntry of repoEntries) {
        if (!repoEntry.isDirectory() || repoEntry.name.startsWith('.')) continue
        results.push({
          workspaceKey,
          repoSlug: repoEntry.name,
          storeRoot: join(wsDir, repoEntry.name),
          hasLocalDir: true,
        })
      }
    }
    return results
  }

  /** Fetch all remote workspaces visible to the authenticated caller. */
  async listRemoteWorkspaces(): Promise<Map<string, RemoteWorkspaceRecord>> {
    const remoteList = this.client.unwrap(await this.client.raw.GET('/api/workspaces'))
    return new Map(remoteList.workspaces.map((ws) => [ws.key, ws]))
  }

  /** Merge local and remote workspace/repo pairs, applying optional workspace and repo filters. */
  mergeSyncTargets(
    localTargets: ReadonlyArray<SyncTarget>,
    remoteWorkspacesByKey: ReadonlyMap<string, RemoteWorkspaceRecord>,
    filters: { workspaceFilter?: string | null; repoFilter?: string | null } = {},
  ): SyncTarget[] {
    const targetsById = new Map<string, SyncTarget>()
    for (const target of localTargets) {
      targetsById.set(`${target.workspaceKey}/${target.repoSlug}`, target)
    }
    for (const ws of remoteWorkspacesByKey.values()) {
      for (const remote of ws.gitRemotes) {
        const id = `${ws.key}/${remote.slug}`
        if (!targetsById.has(id)) {
          targetsById.set(id, {
            workspaceKey: ws.key,
            repoSlug: remote.slug,
            storeRoot: join(this.workspacesRoot, ws.key, remote.slug),
            hasLocalDir: false,
          })
        }
      }
    }

    return Array.from(targetsById.values())
      .filter((t) => !filters.workspaceFilter || t.workspaceKey === filters.workspaceFilter)
      .filter((t) => !filters.repoFilter || matchesRepoFilter(t.repoSlug, filters.repoFilter))
      .sort((a, b) =>
        `${a.workspaceKey}/${a.repoSlug}`.localeCompare(`${b.workspaceKey}/${b.repoSlug}`),
      )
  }

  /** Ensure missing remote workspaces exist and missing repositories are linked (no-op in dry-run). */
  async ensureRemoteWorkspacesAndRepos(
    targets: ReadonlyArray<SyncTarget>,
    remoteWorkspacesByKey: Map<string, RemoteWorkspaceRecord>,
    localMetaByKey: ReadonlyMap<string, LocalWorkspaceMeta>,
    dryRun: boolean,
  ): Promise<ProvisionRemoteWorkspacesResult> {
    const targetsByWorkspace = new Map<string, SyncTarget[]>()
    for (const target of targets) {
      const list = targetsByWorkspace.get(target.workspaceKey) ?? []
      list.push(target)
      targetsByWorkspace.set(target.workspaceKey, list)
    }

    const workspacesCreated: string[] = []
    const workspacesToCreate: string[] = []

    for (const [workspaceKey, wsTargets] of targetsByWorkspace) {
      let remoteWs = remoteWorkspacesByKey.get(workspaceKey)
      const meta = localMetaByKey.get(workspaceKey)

      if (!remoteWs) {
        if (dryRun) {
          workspacesToCreate.push(workspaceKey)
          continue
        }
        const createdOrExisting = await this.createOrFetchRemoteWorkspace(
          workspaceKey,
          meta?.name || workspaceKey,
        )
        remoteWs = createdOrExisting.workspace
        remoteWorkspacesByKey.set(workspaceKey, remoteWs)
        if (createdOrExisting.created) {
          workspacesCreated.push(workspaceKey)
        }
      }

      if (!dryRun && remoteWs) {
        await this.linkMissingRepositories(workspaceKey, remoteWs, wsTargets, meta)
      }
    }

    return { workspacesCreated, workspacesToCreate }
  }

  private async createOrFetchRemoteWorkspace(
    workspaceKey: string,
    name: string,
  ): Promise<{ workspace: RemoteWorkspaceRecord; created: boolean }> {
    try {
      const created = this.client.unwrap(
        await this.client.raw.POST('/api/workspaces', {
          body: { key: workspaceKey, name, visibility: 'private', repositoryUrls: [] },
        }),
      )
      this.logger.info(`Created remote workspace ${workspaceKey}`)
      return { workspace: created.workspace, created: true }
    } catch (error) {
      if (error instanceof DifflabApiError && error.status === 409) {
        const refreshed = this.client.unwrap(
          await this.client.raw.GET('/api/workspaces/{key}', {
            params: { path: { key: workspaceKey } },
          }),
        )
        return { workspace: refreshed.workspace, created: false }
      }
      throw error
    }
  }

  private async linkMissingRepositories(
    workspaceKey: string,
    remoteWs: RemoteWorkspaceRecord,
    wsTargets: ReadonlyArray<SyncTarget>,
    meta?: LocalWorkspaceMeta,
  ): Promise<void> {
    const existingSlugs = new Set(remoteWs.gitRemotes.map((r) => r.slug))
    for (const target of wsTargets) {
      if (existingSlugs.has(target.repoSlug)) continue
      const remoteUrl =
        meta?.remoteUrlsBySlug.get(target.repoSlug) ?? inferRemoteUrlFromSlug(target.repoSlug)
      if (!remoteUrl) continue
      try {
        this.client.unwrap(
          await this.client.raw.POST('/api/workspaces/{key}/repositories', {
            params: { path: { key: workspaceKey } },
            body: { remoteUrl },
          }),
        )
        existingSlugs.add(target.repoSlug)
      } catch (error) {
        if (!(error instanceof DifflabApiError && error.status === 409)) {
          throw error
        }
      }
    }
  }
}

// Helpers ---------------------------------------------------------------------
function inferRemoteUrlFromSlug(repoSlug: string): string | null {
  const parts = repoSlug.split('--').filter(Boolean)
  if (parts.length < 3) return null
  const [host, ...pathParts] = parts
  if (!host || !host.includes('.')) return null
  return `https://${host}/${pathParts.join('/')}`
}

function matchesRepoFilter(repoSlug: string, filter: string): boolean {
  const normalizedSlug = repoSlug.toLowerCase()
  const normalizedFilter = filter
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\.git$/, '')
  if (normalizedSlug === normalizedFilter) return true
  const slugifiedFilter = normalizedFilter.replace(/\//g, '--')
  if (normalizedSlug === slugifiedFilter) return true
  return normalizedSlug.endsWith(`--${slugifiedFilter}`)
}
