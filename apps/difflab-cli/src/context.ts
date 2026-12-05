import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import {
  createDifflabClient,
  DifflabApiError,
  DifflabUpgradeRequiredError,
  type DifflabClient,
} from 'difflab-client-ts'
import { loadDifflabConfig, readRepoConfig } from 'difflab-config'
import { DifflabDb, DifflabDbError } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { canonicalGitUrl, discoverGitRepository, type GitRepository } from 'utils/gitx'
import { MissingGlobalConfig, MissingRepoConfig, RepoStoreError } from './errors.js'
import {
  checkRepoStore,
  ensureWorkspaceStoreMigrated,
  repointLegacyRepoSymlink,
} from './workspaces/repo-store.js'

// Constants -------------------------------------------------------------------
let deprecatedWorkspaceEnvNotified = false
let legacyManifestNotified = false

// Types -----------------------------------------------------------------------
/** Normalized workspace record returned by either local SQLite or remote `/api/*` JSON. */
export type WorkspaceRecord = {
  key: string
  name: string
  gitRemotes: Array<{ id: string; remoteUrl: string; slug: string }>
}

/** Unified workspace operations backed by local SQLite or remote `difflab-web /api/*`. */
export type WorkspaceBackend = {
  createWorkspace(input: {
    key: string
    name: string
    repositoryUrls: string[]
  }): Promise<WorkspaceRecord>
  listWorkspaces(): Promise<WorkspaceRecord[]>
  getWorkspace(key: string): Promise<WorkspaceRecord | undefined>
  linkRepository(input: { workspaceKey: string; remoteUrl: string }): Promise<void>
}

/** Resolved workspace and repository metadata returned to CLI commands and MCP tools. */
export type DifflabContext = {
  workspace: { id: string; name: string }
  repository: { id: string; origin: string; slug: string; localPath: string }
  relatedRepositories: Array<{ id: string; origin: string; slug: string }>
  root: string
}

// API -------------------------------------------------------------------------
/** Run `fn` against remote `/api/*` by default (or overridden `DIFFLAB_API_URL`), or local SQLite when `DIFFLAB_MODE=local`. */
export async function withWorkspaceBackend<T>(
  options: {
    home?: string
    client?: DifflabClient
    clientVersion?: string
  },
  fn: (backend: WorkspaceBackend) => Promise<T>,
): Promise<T> {
  const config = loadDifflabConfig({ home: options.home })
  await ensureWorkspaceStoreMigrated(config.paths)

  if (options.client) {
    return await fn(createRemoteBackend(options.client))
  }
  if (config.remote) {
    if (config.remote.deprecatedWorkspaceEnv && !deprecatedWorkspaceEnvNotified) {
      deprecatedWorkspaceEnvNotified = true
      process.stderr.write(
        'Warning: DIFFLAB_WORKSPACE is deprecated (removed in DIFF-333); use DIFFLAB_ORG instead.\n',
      )
    }
    const client = createDifflabClient({
      mode: 'remote',
      apiUrl: config.remote.apiUrl,
      token: config.remote.token,
      organizationId: config.remote.organizationId,
      clientVersion: options.clientVersion ?? process.env.PREMISE_PACKAGE_VERSION ?? '0.1.0',
    })
    return await fn(createRemoteBackend(client))
  }
  const db = await DifflabDb.open({ mode: 'local', stateDir: config.paths.root })
  try {
    await db.localProfile.ensureLocalProfile(readLocalGitUserProfile())
    return await fn(createLocalBackend(db))
  } finally {
    await db.close()
  }
}

/** Read and validate the active Difflab workspace context for a Git repository at `cwd`. */
export async function readWorkspaceContext(
  cwd = process.cwd(),
  home?: string,
  client?: DifflabClient,
): Promise<DifflabContext> {
  const git = discoverGitRepository(cwd)
  const config = await readRepoConfig(git.root)
  if (!config) throw new MissingRepoConfig(`Missing difflab.yaml in ${git.root}`)
  if (config.legacyProjectSchema && !legacyManifestNotified) {
    legacyManifestNotified = true
    process.stderr.write(
      'Notice: difflab.yaml uses legacy schemaVersion 1 (project.id). Run `difflab migrate` or `difflab doctor --fix` to upgrade to schemaVersion 2.\n',
    )
  }
  return getWorkspaceContext(git, config.workspace.id, home, client)
}

/** Resolve full workspace context for a discovered `git` repository and `workspaceId`. */
export async function getWorkspaceContext(
  git: GitRepository,
  workspaceId: string,
  home?: string,
  injectedClient?: DifflabClient,
): Promise<DifflabContext> {
  const config = loadDifflabConfig({ home })
  await ensureWorkspaceStoreMigrated(config.paths)

  if (!injectedClient && !config.remote) {
    const hasLocalDb = Boolean(await lstatOrNull(config.paths.database))
    const hasLegacyDb = Boolean(await lstatOrNull(config.paths.legacyDatabase))
    if (!hasLocalDb && !hasLegacyDb) {
      throw new MissingGlobalConfig('Missing or invalid global Difflab setup')
    }
  }

  let workspace: WorkspaceRecord | undefined
  try {
    workspace = await withWorkspaceBackend({ home, client: injectedClient }, (backend) =>
      backend.getWorkspace(workspaceId),
    )
  } catch (error) {
    if (error instanceof DifflabUpgradeRequiredError) {
      throw error
    }
    if (error instanceof DifflabApiError || error instanceof DifflabDbError) {
      throw new MissingGlobalConfig('Missing or invalid global Difflab setup', { cause: error })
    }
    throw error
  }
  if (!workspace) {
    throw new MissingGlobalConfig(`Workspace not found: ${workspaceId}`)
  }

  const origin = canonicalGitUrl(git.originUrl)
  const repository = workspace.gitRemotes.find((item) => item.remoteUrl === origin)
  if (!repository) {
    throw new RepoStoreError('Repository is not registered in the selected workspace database')
  }

  const target = join(config.paths.workspaces, workspace.key, repository.slug)
  const legacyTarget = join(config.paths.legacyProjects, workspace.key, repository.slug)
  await repointLegacyRepoSymlink(git.root, legacyTarget, target)
  await checkRepoStore(git.root, target)
  return {
    workspace: { id: workspace.key, name: workspace.name },
    repository: {
      id: repository.id,
      origin: repository.remoteUrl,
      slug: repository.slug,
      localPath: git.root,
    },
    relatedRepositories: workspace.gitRemotes.map((item) => ({
      id: item.id,
      origin: item.remoteUrl,
      slug: item.slug,
    })),
    root: git.root,
  }
}

// Helpers ---------------------------------------------------------------------
function readLocalGitUserProfile(): { name?: string | null; email?: string | null } {
  const readGitConfig = (key: string): string | null => {
    try {
      const value = execFileSync('git', ['config', '--get', key], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      return value || null
    } catch {
      return null
    }
  }
  return {
    name: readGitConfig('user.name'),
    email: readGitConfig('user.email'),
  }
}

function createLocalBackend(db: DifflabDb): WorkspaceBackend {
  return {
    async createWorkspace({ key, name, repositoryUrls }) {
      return await db.workspaces.createWorkspace(key, name, repositoryUrls)
    },
    async listWorkspaces() {
      return await db.workspaces.listWorkspaces()
    },
    async getWorkspace(key) {
      return await db.workspaces.getWorkspaceById(key)
    },
    async linkRepository({ workspaceKey, remoteUrl }) {
      await db.gitRemotes.linkGitRemoteToWorkspace(workspaceKey, remoteUrl)
    },
  }
}

function createRemoteBackend(client: DifflabClient): WorkspaceBackend {
  return {
    async createWorkspace({ key, name, repositoryUrls }) {
      const response = client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: { key, name, repositoryUrls },
        }),
      )
      return response.workspace
    },
    async listWorkspaces() {
      const { workspaces } = client.unwrap(await client.raw.GET('/api/workspaces'))
      return workspaces
    },
    async getWorkspace(key) {
      const response = client.unwrap(
        await client.raw.GET('/api/workspaces/{key}', {
          params: { path: { key } },
        }),
      )
      return response.workspace
    },
    async linkRepository({ workspaceKey, remoteUrl }) {
      client.unwrap(
        await client.raw.POST('/api/workspaces/{key}/repositories', {
          params: { path: { key: workspaceKey } },
          body: { remoteUrl },
        }),
      )
    },
  }
}
