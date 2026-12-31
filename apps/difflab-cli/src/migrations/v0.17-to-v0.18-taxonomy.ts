import { readlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readRepoConfig, writeRepoConfig } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { canonicalGitUrl, discoverGitRepository, repositorySlug } from 'utils/gitx'
import { ensureWorkspaceStoreMigrated, repointLegacyRepoSymlink } from '../workspaces/repo-store.js'
import { defineStoreMigration, type StoreMigrationContext } from './define.js'

// Types -----------------------------------------------------------------------
type TaxonomyInspection = {
  readonly findings: string[]
  readonly gitRoot: string | null
  readonly repoCfg: Awaited<ReturnType<typeof readRepoConfig>>
  readonly legacySymlinkNeedsRepoint: boolean
  readonly legacyTarget: string | null
  readonly newTarget: string | null
}

// API -------------------------------------------------------------------------
/** Versioned v0.17 -> v0.18 migration for workspace taxonomy, manifests, symlinks, and SQLite. */
export const taxonomyMigrationV017ToV018 = defineStoreMigration({
  id: 'taxonomy',
  fromVersion: '0.17',
  toVersion: '0.18',
  description:
    'Upgrade projects/ -> workspaces/, difflab.yaml v1 -> v2, .difflab symlinks, and SQLite',
  optIn: false,
  async check(ctx) {
    const inspected = await inspectTaxonomy(ctx)
    return {
      pending: inspected.findings,
      headerMessage: 'Pending Difflab taxonomy migrations:',
      emptyMessage: 'No pending Difflab taxonomy migrations detected.',
    }
  },
  async apply(ctx) {
    const { config } = ctx
    const inspected = await inspectTaxonomy(ctx)
    const messages: string[] = []
    let appliedCount = 0

    if (await ensureWorkspaceStoreMigrated(config.paths)) {
      appliedCount += 1
      messages.push(
        `Migrated global store ${config.paths.legacyProjects} -> ${config.paths.workspaces} (kept relative compatibility symlink).`,
      )
    }

    if (await lstatOrNull(config.paths.database)) {
      const applied = await DifflabDb.migrate({ dialect: 'sqlite', path: config.paths.database })
      if (applied.length > 0) {
        appliedCount += 1
        messages.push(`Applied local SQLite migrations: ${applied.join(', ')}`)
      }
    }

    if (inspected.gitRoot && inspected.repoCfg?.legacyProjectSchema) {
      await writeRepoConfig(
        { schemaVersion: 2, workspace: { id: inspected.repoCfg.workspace.id } },
        inspected.gitRoot,
        { overwrite: true },
      )
      appliedCount += 1
      messages.push(
        `Upgraded ${join(inspected.gitRoot, 'difflab.yaml')} to schemaVersion 2 (workspace: ${inspected.repoCfg.workspace.id}).`,
      )
    }

    if (
      inspected.gitRoot &&
      inspected.legacySymlinkNeedsRepoint &&
      inspected.legacyTarget &&
      inspected.newTarget
    ) {
      if (
        await repointLegacyRepoSymlink(
          inspected.gitRoot,
          inspected.legacyTarget,
          inspected.newTarget,
        )
      ) {
        appliedCount += 1
        messages.push(`Repointed ${join(inspected.gitRoot, '.difflab')} -> ${inspected.newTarget}`)
      }
    }

    if (config.remote?.deprecatedWorkspaceEnv) {
      messages.push(
        'Note: DIFFLAB_WORKSPACE is deprecated; update your environment to DIFFLAB_ORG.',
      )
    }

    return {
      appliedCount,
      messages,
      emptyMessage: 'Difflab taxonomy is already up to date.',
    }
  },
})

// Helpers ---------------------------------------------------------------------
async function inspectTaxonomy(ctx: StoreMigrationContext): Promise<TaxonomyInspection> {
  const { config, cwd } = ctx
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
    // Outside a Git repository; skip repo-local manifest checks.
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

  return {
    findings,
    gitRoot,
    repoCfg,
    legacySymlinkNeedsRepoint,
    legacyTarget,
    newTarget,
  }
}
