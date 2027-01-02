import type { DifflabClient } from 'difflab-client-ts'
import { validateWorkspaceKey } from 'difflab-config'
import type { ILogLayer } from 'utils/logx'
import { createCliContext, type CliContext } from '../context.js'
import { DifflabError } from '../errors.js'
import { ensureWorkspaceStoreMigrated } from '../workspaces/repo-store.js'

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
  logger?: ILogLayer
  context?: CliContext
  write: (message: string) => void
}

// API -------------------------------------------------------------------------
/** Run two-way sync across the global `~/.difflab/workspaces` store (optionally filtered by `--workspace` / `--repo`). */
export async function runDifflabSync(options: SyncCommandOptions): Promise<void> {
  const { write } = options
  const ctx =
    options.context ??
    createCliContext({
      home: options.home,
      org: options.org,
      client: options.client,
      clientVersion: options.clientVersion,
      logger: options.logger,
    })

  if (!ctx.client && !ctx.config.remote) {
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

  if (!ctx.sync) {
    throw new DifflabError(
      'Organization handle or ID is required for remote sync. Run `difflab login`, pass --org <handle>, or set DIFFLAB_ORG.',
    )
  }

  if (!options.dryRun) {
    await ensureWorkspaceStoreMigrated(ctx.config.paths)
  }

  const result = await ctx.sync.syncAll({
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
                skipped: 0,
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
        skipped: result.skipped,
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
      const skippedSuffix = item.skipped > 0 ? `, ${item.skipped} skipped (missing remote)` : ''
      const conflictSuffix = item.conflicts > 0 ? `, ${item.conflicts} conflict(s) preserved` : ''
      write(
        `Synced ${item.workspaceKey}/${item.repoSlug}: ${item.uploaded} uploaded, ${item.downloaded} downloaded, ${item.unchanged} unchanged${skippedSuffix}${conflictSuffix}.`,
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
