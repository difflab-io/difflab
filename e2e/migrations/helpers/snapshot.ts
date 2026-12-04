import { cp, lstat, mkdir, readdir, readlink, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Types -----------------------------------------------------------------------
/** Snapshot target directories for a `before` or `after` migration capture. */
export type MigrationSnapshotInput = {
  rootDir: string
  difflabHome: string
  repoDir: string
}

/** Captured directory trees for root `difflab-home` and project-specific `repo`. */
export type MigrationSnapshotResult = {
  snapshotDir: string
  difflabHomeSnapshot: string
  repoSnapshot: string
  difflabHomeTree: string
  repoTree: string
}

// API -------------------------------------------------------------------------
/** Copy root `difflab-home` and project-specific `repo` artifacts into `outputs/.../<label>/` with tree dumps. */
export async function snapshotMigrationState(
  label: 'before' | 'after',
  input: MigrationSnapshotInput,
): Promise<MigrationSnapshotResult> {
  const snapshotDir = join(input.rootDir, label)
  const difflabHomeSnapshot = join(snapshotDir, 'difflab-home')
  const repoSnapshot = join(snapshotDir, 'repo')

  await rm(snapshotDir, { recursive: true, force: true })
  await mkdir(snapshotDir, { recursive: true })

  // Preserve symlinks inside difflab-home (such as projects -> workspaces) and skip .git inside repo.
  await cp(input.difflabHome, difflabHomeSnapshot, {
    recursive: true,
    verbatimSymlinks: true,
  })
  await cp(input.repoDir, repoSnapshot, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => !source.endsWith('/.git') && !source.includes('/.git/'),
  })

  // Also capture a materialized copy of the repo's `.difflab/` contents so reviewers can browse files directly.
  const repoDifflabLink = join(input.repoDir, '.difflab')
  const linkStat = await lstatOrNull(repoDifflabLink)
  if (linkStat?.isSymbolicLink()) {
    const linkTarget = await readlink(repoDifflabLink)
    await writeFile(join(repoSnapshot, '.difflab-symlink-target.txt'), `${linkTarget}\n`, 'utf8')
    await cp(repoDifflabLink, join(repoSnapshot, 'difflab-resolved'), {
      recursive: true,
      dereference: true,
    })
  }

  const difflabHomeTree = await renderTree(input.difflabHome, 'difflab-home')
  const repoTree = await renderTree(input.repoDir, 'repo', new Set(['.git']))

  await writeFile(join(snapshotDir, 'difflab-home-tree.txt'), `${difflabHomeTree}\n`, 'utf8')
  await writeFile(join(snapshotDir, 'repo-tree.txt'), `${repoTree}\n`, 'utf8')

  return {
    snapshotDir,
    difflabHomeSnapshot,
    repoSnapshot,
    difflabHomeTree,
    repoTree,
  }
}

/** Write a human-readable `summary.md` comparing `before` and `after` root and project-specific trees. */
export async function writeMigrationSummary(
  rootDir: string,
  before: MigrationSnapshotResult,
  after: MigrationSnapshotResult,
): Promise<string> {
  const summaryPath = join(rootDir, 'summary.md')
  const content = [
    '# Migration E2E Artifact Summary',
    '',
    '## Before Migration (published `difflab@0.17.0`)',
    '',
    '### Root `difflab-home/`',
    '',
    '```text',
    before.difflabHomeTree,
    '```',
    '',
    '### Project-specific `repo/`',
    '',
    '```text',
    before.repoTree,
    '```',
    '',
    '## After Migration (current `difflab` + repeated ops)',
    '',
    '### Root `difflab-home/`',
    '',
    '```text',
    after.difflabHomeTree,
    '```',
    '',
    '### Project-specific `repo/`',
    '',
    '```text',
    after.repoTree,
    '```',
    '',
  ].join('\n')
  await writeFile(summaryPath, content, 'utf8')
  return summaryPath
}

// Helpers ---------------------------------------------------------------------
async function renderTree(
  dir: string,
  rootLabel: string,
  skipNames: ReadonlySet<string> = new Set(),
): Promise<string> {
  const lines: string[] = [`${rootLabel}/`]
  await walkTree(dir, '', lines, skipNames)
  return lines.join('\n')
}

async function walkTree(
  dir: string,
  prefix: string,
  lines: string[],
  skipNames: ReadonlySet<string>,
): Promise<void> {
  const entries = (await readdir(dir)).filter((name) => !skipNames.has(name)).sort()
  for (let i = 0; i < entries.length; i += 1) {
    const name = entries[i]!
    const isLast = i === entries.length - 1
    const connector = isLast ? '└── ' : '├── '
    const fullPath = join(dir, name)
    const info = await lstat(fullPath)
    if (info.isSymbolicLink()) {
      const target = await readlink(fullPath)
      lines.push(`${prefix}${connector}${name} -> ${target}`)
    } else if (info.isDirectory()) {
      lines.push(`${prefix}${connector}${name}/`)
      const nextPrefix = `${prefix}${isLast ? '    ' : '│   '}`
      await walkTree(fullPath, nextPrefix, lines, skipNames)
    } else {
      lines.push(`${prefix}${connector}${name}`)
    }
  }
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path)
  } catch {
    return null
  }
}
