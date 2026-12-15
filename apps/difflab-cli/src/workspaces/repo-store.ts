import { mkdir, readlink, rename, symlink, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { DifflabPaths } from 'difflab-config'
import { lstatOrNull } from 'utils/fsx'
import { addPathToGitExcludes } from 'utils/gitx'
import { RepoStoreError } from '../errors.js'

// API -------------------------------------------------------------------------
/** Automatically migrate `$DIFFLAB_HOME/projects` to `$DIFFLAB_HOME/workspaces` with a relative compatibility symlink. */
export async function ensureWorkspaceStoreMigrated(paths: DifflabPaths): Promise<boolean> {
  const legacyStat = await lstatOrNull(paths.legacyProjects)
  const currentStat = await lstatOrNull(paths.workspaces)
  if (!legacyStat || legacyStat.isSymbolicLink() || !legacyStat.isDirectory()) {
    return false
  }
  if (currentStat) {
    if (!currentStat.isSymbolicLink()) return false
    const resolvedTarget = resolve(dirname(paths.workspaces), await readlink(paths.workspaces))
    if (resolvedTarget !== resolve(paths.legacyProjects)) return false
    await unlink(paths.workspaces)
  }
  await rename(paths.legacyProjects, paths.workspaces)
  try {
    await symlink('workspaces', paths.legacyProjects)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  }
  return true
}

/** Repoint an untracked `.difflab` symlink from a legacy `projects/` target to the matching `workspaces/` directory. */
export async function repointLegacyRepoSymlink(
  root: string,
  legacyTarget: string,
  target: string,
): Promise<boolean> {
  const link = join(root, '.difflab')
  const entry = await lstatOrNull(link)
  if (!entry?.isSymbolicLink()) return false
  const currentResolved = resolve(root, await readlink(link))
  if (currentResolved !== resolve(legacyTarget)) return false
  const targetStat = await lstatOrNull(target)
  if (!targetStat?.isDirectory()) return false
  await unlink(link)
  await symlink(target, link)
  return true
}

/** Check that repository store paths are safe without creating or changing anything. */
export async function preflightRepoStore(
  root: string,
  target: string,
  legacyTarget?: string,
): Promise<void> {
  for (const path of [root, dirname(target)]) {
    const entry = await lstatOrNull(path)
    if (entry && !entry.isDirectory())
      throw new RepoStoreError(`Refusing non-directory repository path: ${path}`)
  }
  const targetStat = await lstatOrNull(target)
  if (targetStat && !targetStat.isDirectory())
    throw new RepoStoreError(`Refusing existing target: ${target}`)
  const link = join(root, '.difflab')
  const entry = await lstatOrNull(link)
  if (entry) {
    if (!entry.isSymbolicLink())
      throw new RepoStoreError(`Refusing to replace existing .difflab path: ${link}`)
    const resolved = resolve(root, await readlink(link))
    const matchesTarget = resolved === resolve(target)
    const matchesLegacy = legacyTarget ? resolved === resolve(legacyTarget) : false
    if (!matchesTarget && !matchesLegacy)
      throw new RepoStoreError(`.difflab already links elsewhere: ${link}`)
  }
}

/** Verify the repository store and optionally record its Git exclude entry. */
export async function checkRepoStore(
  root: string,
  target: string,
  excludePath?: string,
): Promise<void> {
  const link = join(root, '.difflab')
  const entry = await lstatOrNull(link)
  if (!entry) throw new RepoStoreError(`Missing .difflab symlink at ${link}`)
  if (!entry.isSymbolicLink())
    throw new RepoStoreError(`Refusing to replace existing .difflab path: ${link}`)
  if (resolve(root, await readlink(link)) !== resolve(target))
    throw new RepoStoreError(`.difflab already links elsewhere: ${link}`)
  const targetStat = await lstatOrNull(target)
  if (!targetStat?.isDirectory())
    throw new RepoStoreError(`Missing or invalid .difflab target directory: ${target}`)
  if (excludePath) await addPathToGitExcludes(excludePath, '/.difflab')
}

/** Create the target and symlink, then verify and exclude the repository store. */
export async function ensureRepoStore(
  root: string,
  target: string,
  excludePath?: string,
  legacyTarget?: string,
): Promise<void> {
  await preflightRepoStore(root, target, legacyTarget)
  if (!(await lstatOrNull(target))) {
    try {
      await mkdir(target, { recursive: true, mode: 0o700 })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
  }
  if (legacyTarget) {
    await repointLegacyRepoSymlink(root, legacyTarget, target)
  }
  const link = join(root, '.difflab')
  if (!(await lstatOrNull(link))) {
    try {
      await symlink(target, link)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
  }
  await checkRepoStore(root, target, excludePath)
}
