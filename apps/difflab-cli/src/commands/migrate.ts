import { cp, mkdir, readdir, readlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createDifflabClient, DifflabApiError, type DifflabClient } from 'difflab-client-ts'
import {
  loadDifflabConfig,
  readRepoConfig,
  validateWorkspaceKey,
  writeRepoConfig,
} from 'difflab-config'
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
  workspaceMap?: string[]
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

  const repoCfg = gitRoot ? await readRepoConfig(gitRoot, { autoMigrate: false }) : null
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

  let organizationId = config.remote?.organizationId
  if (!options.client && !organizationId && config.remote) {
    const discoveryClient = createDifflabClient({
      mode: 'remote',
      apiUrl: config.remote.apiUrl,
      token: config.remote.token,
      clientVersion: options.clientVersion ?? process.env.PREMISE_PACKAGE_VERSION ?? '0.1.0',
    })
    try {
      const { organizations } = discoveryClient.unwrap(
        await discoveryClient.raw.GET('/api/organizations'),
      )
      const personal = organizations.find((org) => org.kind === 'personal')
      if (personal) {
        organizationId = personal.id
      }
    } catch {
      // Fall back to explicit DIFFLAB_ORG validation on the workspace call below.
    }
  }

  const client =
    options.client ??
    createDifflabClient({
      mode: 'remote',
      apiUrl: config.remote!.apiUrl,
      token: config.remote!.token,
      organizationId,
      clientVersion: options.clientVersion ?? process.env.PREMISE_PACKAGE_VERSION ?? '0.1.0',
    })

  const db = await DifflabDb.open({ mode: 'local', stateDir: config.paths.root })
  try {
    const localWorkspaces = await db.workspaces.listWorkspaces()
    if (localWorkspaces.length === 0) {
      write('No local workspaces to push.')
      return
    }

    const keyMap = parseWorkspaceMap(options.workspaceMap ?? [])
    const remoteList = client.unwrap(await client.raw.GET('/api/workspaces'))
    const remoteByKey = new Map(remoteList.workspaces.map((ws) => [ws.key, ws]))
    const remoteRepoOwner = new Map<string, string>()
    for (const remoteWs of remoteList.workspaces) {
      for (const repo of remoteWs.gitRemotes ?? []) {
        remoteRepoOwner.set(repo.remoteUrl, remoteWs.key)
      }
    }

    // Preflight: block org sync if any local workspace has a repo owned by a different remote workspace key.
    const mismatches: Array<{
      localKey: string
      targetKey: string
      remoteUrl: string
      remoteOwnerKey: string
    }> = []
    for (const ws of localWorkspaces) {
      const targetKey = keyMap.get(ws.key) ?? ws.key
      for (const remote of ws.gitRemotes) {
        const remoteOwnerKey = remoteRepoOwner.get(remote.remoteUrl)
        if (remoteOwnerKey && remoteOwnerKey !== targetKey) {
          mismatches.push({
            localKey: ws.key,
            targetKey,
            remoteUrl: remote.remoteUrl,
            remoteOwnerKey,
          })
        }
      }
    }

    if (mismatches.length > 0) {
      const details = mismatches
        .map(
          (m) =>
            `  - Local workspace ${m.localKey} links ${m.remoteUrl}, which belongs to remote workspace ${m.remoteOwnerKey}`,
        )
        .join('\n')
      const mapFlags = [
        ...new Set(mismatches.map((m) => `--map ${m.localKey}=${m.remoteOwnerKey}`)),
      ]
      throw new DifflabError(
        [
          'Blocked push to organization due to workspace key mismatches (no remote changes were made; local data is intact):',
          details,
          'Resolve by either:',
          `  1. Remapping into the organization workspace: difflab migrate --push ${mapFlags.join(' ')}`,
          '  2. Pushing to your personal organization instead: DIFFLAB_ORG=<personal-org> difflab migrate --push',
        ].join('\n'),
      )
    }

    // Apply any explicit --map LOCAL=REMOTE remaps to local store dirs and the active checkout.
    const cwd = options.cwd ?? process.cwd()
    for (const [localKey, targetKey] of keyMap.entries()) {
      if (localKey === targetKey) continue
      await mergeLocalWorkspaceStore(config.paths.workspaces, localKey, targetKey)
      await remapCurrentRepoIfMatching(cwd, config.paths.workspaces, localKey, targetKey, write)
    }

    let imported = 0
    let skipped = 0
    let remapped = 0

    for (const ws of localWorkspaces) {
      const targetKey = keyMap.get(ws.key) ?? ws.key
      const isRemapped = targetKey !== ws.key
      const existingRemote = remoteByKey.get(targetKey)

      if (!existingRemote) {
        try {
          const created = client.unwrap(
            await client.raw.POST('/api/workspaces', {
              body: {
                key: targetKey,
                name: ws.name,
                repositoryUrls: ws.gitRemotes.map((r) => r.remoteUrl),
              },
            }),
          )
          remoteByKey.set(targetKey, created.workspace)
          imported += 1
          write(
            isRemapped
              ? `Imported workspace ${ws.key} -> ${targetKey} (${ws.name})`
              : `Imported workspace ${targetKey} (${ws.name})`,
          )
          continue
        } catch (error) {
          if (!(error instanceof DifflabApiError && error.status === 409)) {
            throw error
          }
        }
      }

      if (isRemapped) {
        remapped += 1
        write(`Remapped local workspace ${ws.key} -> existing remote workspace ${targetKey}`)
      } else {
        skipped += 1
      }
      const existingUrls = new Set(existingRemote?.gitRemotes?.map((r) => r.remoteUrl) ?? [])
      for (const remote of ws.gitRemotes) {
        if (existingUrls.has(remote.remoteUrl)) continue
        client.unwrap(
          await client.raw.POST('/api/workspaces/{key}/repositories', {
            params: { path: { key: targetKey } },
            body: { remoteUrl: remote.remoteUrl },
          }),
        )
        existingUrls.add(remote.remoteUrl)
      }
    }

    write(
      `Push complete: ${imported} imported, ${remapped} remapped, ${skipped} already present. Local data was preserved.`,
    )
  } finally {
    await db.close()
  }
}

function parseWorkspaceMap(entries: string[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const raw of entries) {
    const eq = raw.indexOf('=')
    if (eq <= 0 || eq === raw.length - 1) {
      throw new DifflabError(`Invalid --map value "${raw}"; expected <LOCAL_KEY>=<REMOTE_KEY>`)
    }
    const localKey = validateWorkspaceKey(raw.slice(0, eq))
    const remoteKey = validateWorkspaceKey(raw.slice(eq + 1))
    map.set(localKey, remoteKey)
  }
  return map
}

async function mergeLocalWorkspaceStore(
  workspacesRoot: string,
  localKey: string,
  targetKey: string,
): Promise<void> {
  const sourceDir = join(workspacesRoot, localKey)
  const sourceStat = await lstatOrNull(sourceDir)
  if (!sourceStat?.isDirectory()) return
  const targetDir = join(workspacesRoot, targetKey)
  await mkdir(targetDir, { recursive: true })
  const entries = await readdir(sourceDir)
  for (const entry of entries) {
    await cp(join(sourceDir, entry), join(targetDir, entry), {
      recursive: true,
      force: false,
      errorOnExist: false,
    })
  }
}

async function remapCurrentRepoIfMatching(
  cwd: string,
  workspacesRoot: string,
  localKey: string,
  targetKey: string,
  write: (message: string) => void,
): Promise<void> {
  let gitRoot: string
  let gitOrigin: string
  try {
    const git = discoverGitRepository(cwd)
    gitRoot = git.root
    gitOrigin = git.originUrl
  } catch {
    return
  }
  const repoCfg = await readRepoConfig(gitRoot, { autoMigrate: false })
  if (!repoCfg || repoCfg.workspace.id !== localKey) return

  await writeRepoConfig({ schemaVersion: 2, workspace: { id: targetKey } }, gitRoot, {
    overwrite: true,
  })
  const slug = repositorySlug(canonicalGitUrl(gitOrigin))
  const oldTarget = join(workspacesRoot, localKey, slug)
  const newTarget = join(workspacesRoot, targetKey, slug)
  await mkdir(newTarget, { recursive: true })
  await repointLegacyRepoSymlink(gitRoot, oldTarget, newTarget)
  write(`Updated ${join(gitRoot, 'difflab.yaml')} and .difflab (${localKey} -> ${targetKey})`)
}
