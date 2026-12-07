import { createDifflabClient, type DifflabClient } from 'difflab-client-ts'
import { loadDifflabConfig, validateWorkspaceKey } from 'difflab-config'
import { DifflabError } from '../errors.js'
import { ArtifactSyncService } from '../services/sync.js'
import { WorkspaceService } from '../services/workspace.js'

// Types -----------------------------------------------------------------------
/** Options for `runDifflabSync`. */
export type SyncCommandOptions = {
  home?: string
  cwd?: string
  org?: string
  workspace?: string
  repo?: string
  dryRun?: boolean
  prefer?: 'local' | 'remote'
  json?: boolean
  client?: DifflabClient
  clientVersion?: string
  write: (message: string) => void
}

// API -------------------------------------------------------------------------
/** Run two-way sync across the global `~/.difflab/workspaces` store (optionally filtered by `--workspace` / `--repo`). */
export async function runDifflabSync(options: SyncCommandOptions): Promise<void> {
  const { write } = options
  const config = loadDifflabConfig({ home: options.home })

  if (!options.client && !config.remote) {
    write(
      options.json
        ? JSON.stringify({
            mode: 'local',
            synced: false,
            message: 'Local mode has no remote sync configured.',
          })
        : 'Local mode has no remote sync configured.',
    )
    return
  }

  const organizationId = options.org?.trim() || config.remote?.organizationId
  if (!options.client && !organizationId) {
    throw new DifflabError(
      'Organization handle or ID is required for remote sync. Run `difflab login`, pass --org <handle>, or set DIFFLAB_ORG.',
    )
  }

  const client =
    options.client ??
    createDifflabClient(
      {
        mode: 'remote',
        apiUrl: config.remote!.apiUrl,
        token: config.remote!.token,
        organizationId,
        clientVersion: options.clientVersion ?? process.env.PREMISE_PACKAGE_VERSION ?? '0.1.0',
      },
      { fetch: createUserHeaderFetch(process.env.DIFFLAB_USER_ID?.trim()) },
    )

  const workspaceService = WorkspaceService.withOptions({
    client,
    stateRoot: config.paths.root,
    workspacesRoot: config.paths.workspaces,
  })
  const syncService = ArtifactSyncService.withOptions({
    client,
    workspaces: workspaceService,
  })

  const result = await syncService.syncAll({
    workspaceFilter: options.workspace?.trim()
      ? validateWorkspaceKey(options.workspace.trim())
      : null,
    repoFilter: options.repo?.trim() || null,
    dryRun: options.dryRun,
    prefer: options.prefer,
  })

  if (result.empty) {
    if (options.json) {
      write(
        JSON.stringify(
          result.dryRun
            ? {
                dryRun: true,
                uploads: 0,
                downloads: 0,
                conflicts: 0,
                unchanged: 0,
                workspacesToCreate: [],
                targets: [],
              }
            : {
                dryRun: false,
                uploaded: 0,
                downloaded: 0,
                unchanged: 0,
                workspacesCreated: [],
                targets: [],
              },
        ),
      )
    } else {
      write('No workspaces or repositories found to sync.')
    }
    return
  }

  if (result.dryRun) {
    if (options.json) {
      write(
        JSON.stringify({
          dryRun: true,
          uploads: result.uploads,
          downloads: result.downloads,
          conflicts: result.conflicts,
          unchanged: result.unchanged,
          workspacesToCreate: result.workspacesToCreate,
          targets: result.targets,
        }),
      )
    } else {
      for (const item of result.targets) {
        write(
          `Sync dry-run (${item.workspaceKey}/${item.repoSlug}): ${item.uploads} upload(s), ${item.downloads} download(s), ${item.conflicts} conflict(s), ${item.unchanged} unchanged.`,
        )
      }
      if (result.workspacesToCreate.length > 0) {
        write(`Workspaces to create on remote: ${result.workspacesToCreate.join(', ')}`)
      }
    }
    return
  }

  if (options.json) {
    write(
      JSON.stringify({
        dryRun: false,
        uploaded: result.uploaded,
        downloaded: result.downloaded,
        conflicts: result.conflicts,
        unchanged: result.unchanged,
        workspacesCreated: result.workspacesCreated,
        targets: result.targets,
      }),
    )
  } else {
    if (result.workspacesCreated.length > 0) {
      write(`Created remote workspace(s): ${result.workspacesCreated.join(', ')}`)
    }
    for (const item of result.targets) {
      const conflictSuffix = item.conflicts > 0 ? `, ${item.conflicts} conflict(s) preserved` : ''
      write(
        `Synced ${item.workspaceKey}/${item.repoSlug}: ${item.uploaded} uploaded, ${item.downloaded} downloaded, ${item.unchanged} unchanged${conflictSuffix}.`,
      )
    }
  }

  if (result.conflictEntries.length > 0) {
    const paths = result.conflictEntries
      .map((c) => `  - ${c.workspaceKey}/${c.repoSlug}: ${c.kind}/${c.slug}/${c.relativePath}`)
      .join('\n')
    throw new DifflabError(
      `Sync preserved both sides for two-sided conflicts (re-run with --prefer local or --prefer remote):\n${paths}`,
    )
  }
}

// Helpers ---------------------------------------------------------------------
function createUserHeaderFetch(userIdHeader?: string): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (!userIdHeader) return fetch(input, init)
    if (input instanceof Request) {
      const cloned = new Request(input, init)
      if (!cloned.headers.has('x-difflab-user')) {
        cloned.headers.set('x-difflab-user', userIdHeader)
      }
      return fetch(cloned)
    }
    const headers = new Headers(init?.headers)
    if (!headers.has('x-difflab-user')) {
      headers.set('x-difflab-user', userIdHeader)
    }
    return fetch(input, { ...init, headers })
  }) as typeof fetch
}
