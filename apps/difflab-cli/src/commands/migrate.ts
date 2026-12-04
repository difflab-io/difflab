import { readlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createDifflabClient, DifflabApiError, type DifflabClient } from 'difflab-client-ts'
import { loadDifflabConfig, readRepoConfig, writeRepoConfig } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { canonicalGitUrl, discoverGitRepository, repositorySlug } from 'utils/gitx'
import { DifflabError } from '../errors.js'
import { ensureWorkspaceStoreMigrated, repointLegacyRepoSymlink } from '../workspaces/repo-store.js'

// Types -----------------------------------------------------------------------
/** Options for `runDifflabMigrate`. */
export type MigrateCommandOptions = {
  home?: string
  cwd?: string
  check?: boolean
  push?: boolean
  client?: DifflabClient
  clientVersion?: string
  write: (message: string) => void
}

// API -------------------------------------------------------------------------
/** Diagnose or apply global `$DIFFLAB_HOME`, repo-local `difflab.yaml`, and local-to-cloud `--push` migrations. */
export async function runDifflabMigrate(options: MigrateCommandOptions): Promise<void> {
  const { write } = options
  const config = loadDifflabConfig({ home: options.home })
  const cwd = options.cwd ?? process.cwd()

  if (options.push) {
    await runPushToRemote(config, options)
    return
  }

  const findings: string[] = []
  const legacyStoreStat = await lstatOrNull(config.paths.legacyProjects)
  const workspacesStoreStat = await lstatOrNull(config.paths.workspaces)
  const needsStoreMove =
    Boolean(
      legacyStoreStat && !legacyStoreStat.isSymbolicLink() && legacyStoreStat.isDirectory(),
    ) && !workspacesStoreStat
  if (needsStoreMove) {
    findings.push(`Global store: ${config.paths.legacyProjects} -> ${config.paths.workspaces}`)
  }
  if (config.remote?.deprecatedWorkspaceEnv) {
    findings.push('Environment: DIFFLAB_WORKSPACE is deprecated; switch to DIFFLAB_ORG')
  }

  let gitRoot: string | null = null
  let gitOrigin: string | null = null
  try {
    const git = discoverGitRepository(cwd)
    gitRoot = git.root
    gitOrigin = git.originUrl
  } catch {
    gitRoot = null
  }

  const repoCfg = gitRoot ? await readRepoConfig(gitRoot) : null
  if (repoCfg?.legacyProjectSchema) {
    findings.push(`Repo manifest: ${join(gitRoot!, 'difflab.yaml')} uses legacy schemaVersion 1`)
  }

  let legacySymlinkNeedsRepoint = false
  let legacyTarget: string | null = null
  let newTarget: string | null = null
  if (gitRoot && gitOrigin && repoCfg) {
    const slug = repositorySlug(canonicalGitUrl(gitOrigin))
    legacyTarget = join(config.paths.legacyProjects, repoCfg.workspace.id, slug)
    newTarget = join(config.paths.workspaces, repoCfg.workspace.id, slug)
    const linkPath = join(gitRoot, '.difflab')
    const linkStat = await lstatOrNull(linkPath)
    if (linkStat?.isSymbolicLink()) {
      const target = resolve(gitRoot, await readlink(linkPath))
      if (target === resolve(legacyTarget)) {
        legacySymlinkNeedsRepoint = true
        findings.push(`Repo symlink: ${linkPath} points to legacy projects/ path`)
      }
    }
  }

  if (options.check) {
    if (findings.length === 0) {
      write('No pending Difflab taxonomy migrations detected.')
      return
    }
    write('Pending Difflab taxonomy migrations:')
    for (const item of findings) write(`  - ${item}`)
    return
  }

  let appliedCount = 0
  if (await ensureWorkspaceStoreMigrated(config.paths)) {
    appliedCount += 1
    write(
      `Migrated global store ${config.paths.legacyProjects} -> ${config.paths.workspaces} (kept relative compatibility symlink).`,
    )
  }

  if (await lstatOrNull(config.paths.database)) {
    const applied = await DifflabDb.migrate({ dialect: 'sqlite', path: config.paths.database })
    if (applied.length > 0) {
      appliedCount += 1
      write(`Applied local SQLite migrations: ${applied.join(', ')}`)
    }
  }

  if (gitRoot && repoCfg?.legacyProjectSchema) {
    await writeRepoConfig({ schemaVersion: 2, workspace: { id: repoCfg.workspace.id } }, gitRoot, {
      overwrite: true,
    })
    appliedCount += 1
    write(
      `Upgraded ${join(gitRoot, 'difflab.yaml')} to schemaVersion 2 (workspace: ${repoCfg.workspace.id}).`,
    )
  }

  if (gitRoot && legacySymlinkNeedsRepoint && legacyTarget && newTarget) {
    if (await repointLegacyRepoSymlink(gitRoot, legacyTarget, newTarget)) {
      appliedCount += 1
      write(`Repointed ${join(gitRoot, '.difflab')} -> ${newTarget}`)
    }
  }

  if (config.remote?.deprecatedWorkspaceEnv) {
    write('Note: DIFFLAB_WORKSPACE is deprecated; update your environment to DIFFLAB_ORG.')
  }
  if (appliedCount === 0) {
    write('Difflab taxonomy is already up to date.')
  }
}

// Helpers ---------------------------------------------------------------------
async function runPushToRemote(
  config: ReturnType<typeof loadDifflabConfig>,
  options: MigrateCommandOptions,
): Promise<void> {
  const { write } = options
  if (!options.client && !config.remote) {
    throw new DifflabError(
      'migrate --push requires a remote target (set DIFFLAB_API_URL, DIFFLAB_API_TOKEN, and DIFFLAB_ORG)',
    )
  }
  const hasLocalDb =
    Boolean(await lstatOrNull(config.paths.database)) ||
    Boolean(await lstatOrNull(config.paths.legacyDatabase))
  if (!hasLocalDb) {
    write('No local Difflab database found to push.')
    return
  }

  const client =
    options.client ??
    createDifflabClient({
      mode: 'remote',
      apiUrl: config.remote!.apiUrl,
      token: config.remote!.token,
      organizationId: config.remote!.organizationId,
      clientVersion: options.clientVersion ?? process.env.PREMISE_PACKAGE_VERSION ?? '0.1.0',
    })

  const db = await DifflabDb.open({ mode: 'local', stateDir: config.paths.root })
  try {
    const localWorkspaces = await db.workspaces.listWorkspaces()
    if (localWorkspaces.length === 0) {
      write('No local workspaces to push.')
      return
    }
    let imported = 0
    let skipped = 0
    let conflicts = 0

    for (const ws of localWorkspaces) {
      let wsExists = false
      try {
        client.unwrap(
          await client.raw.POST('/api/workspaces', {
            body: {
              key: ws.key,
              name: ws.name,
              repositoryUrls: ws.gitRemotes.map((r) => r.remoteUrl),
            },
          }),
        )
        imported += 1
        write(`Imported workspace ${ws.key} (${ws.name})`)
        continue
      } catch (error) {
        if (error instanceof DifflabApiError && error.status === 409) {
          wsExists = true
        } else {
          throw error
        }
      }

      if (wsExists) {
        try {
          client.unwrap(
            await client.raw.GET('/api/workspaces/{key}', { params: { path: { key: ws.key } } }),
          )
          skipped += 1
          for (const remote of ws.gitRemotes) {
            try {
              client.unwrap(
                await client.raw.POST('/api/workspaces/{key}/repositories', {
                  params: { path: { key: ws.key } },
                  body: { remoteUrl: remote.remoteUrl },
                }),
              )
            } catch (error) {
              if (error instanceof DifflabApiError && error.status === 409) {
                conflicts += 1
                write(`Conflict linking ${remote.remoteUrl} to ${ws.key}: ${error.message}`)
              } else {
                throw error
              }
            }
          }
        } catch (error) {
          if (error instanceof DifflabApiError && error.status === 404) {
            conflicts += 1
            write(
              `Conflict importing workspace ${ws.key}: one of its repositories is already linked to another remote workspace.`,
            )
          } else {
            throw error
          }
        }
      }
    }

    write(
      `Push complete: ${imported} imported, ${skipped} already present, ${conflicts} conflicts. Local data was preserved.`,
    )
  } finally {
    await db.close()
  }
}
