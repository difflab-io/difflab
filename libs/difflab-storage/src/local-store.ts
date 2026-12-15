import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDirectory, lstatOrNull, readdirOrEmpty, readTextOrNull, statOrNull } from 'utils/fsx'
import { artifactKindToDir, assertSafeRelativePath, type StorageArtifactKind } from './keys.js'

// Constants -------------------------------------------------------------------
const ALL_KINDS: readonly StorageArtifactKind[] = [
  'plan',
  'flow',
  'review',
  'explore',
  'blame',
  'rootcause',
]

const PRIMARY_DOC_BY_KIND: Record<StorageArtifactKind, string> = {
  plan: 'PLAN.md',
  flow: 'FLOW.md',
  review: 'REVIEW.md',
  explore: 'SUMMARY.md',
  blame: 'BLAME.md',
  rootcause: 'ROOTCAUSE.md',
}

// Types -----------------------------------------------------------------------
/** Optional filters for listing artifacts from a local workspace directory. */
export type LocalArtifactFilter = {
  readonly kind?: StorageArtifactKind
  readonly repoSlug?: string
  readonly status?: string
  readonly query?: string
}

/** Optional filters for streaming local artifacts across one or all workspaces. */
export type LocalArtifactIterateFilter = {
  readonly workspaceKey?: string
  readonly kind?: StorageArtifactKind
  readonly repoSlug?: string
  readonly files?: readonly string[]
}

/** Summary metadata for one artifact scanned from local `$DIFFLAB_HOME/workspaces/`. */
export type LocalArtifactSummary = {
  readonly id: string
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly kind: StorageArtifactKind
  readonly slug: string
  readonly title: string
  readonly status: string | null
  readonly createdByUserId: string | null
  readonly updatedAt: string
  readonly fileCount: number
}

/** Detailed artifact payload including text content of all files inside the artifact directory. */
export type LocalArtifactDetail = LocalArtifactSummary & {
  readonly files: Array<{
    readonly relativePath: string
    readonly content: string
    readonly sizeBytes: number
  }>
}

// API -------------------------------------------------------------------------
/** Extract the first H1 title and optional `Status:` metadata line from a Markdown document. */
export function parseArtifactMarkdownMeta(
  content: string,
  fallbackTitle: string,
): { title: string; status: string | null } {
  const titleMatch = content.match(/^#\s+(.+)$/m)
  const statusMatch = content.match(/^-\s+\*\*Status:\*\*\s*(.+)$/im)
  return {
    title: titleMatch?.[1]?.trim() || fallbackTitle,
    status: statusMatch?.[1]?.trim() || null,
  }
}

/** Local filesystem artifact reader rooted at `$DIFFLAB_HOME/workspaces/`. */
export class LocalStore {
  readonly workspacesRoot: string

  private constructor(workspacesRoot: string) {
    this.workspacesRoot = workspacesRoot
  }

  /** Open a local artifact store rooted at the given `workspaces` directory. */
  static open(workspacesRoot: string): LocalStore {
    return new LocalStore(workspacesRoot)
  }

  /** List workspace directory keys present directly under `workspacesRoot`. */
  async listWorkspaceKeys(): Promise<string[]> {
    const entries = await readdirOrEmpty(this.workspacesRoot)
    const keys: string[] = []
    for (const name of entries) {
      if (await isDirectory(join(this.workspacesRoot, name))) {
        keys.push(name)
      }
    }
    return keys.sort()
  }

  /**
   * Stream detailed artifact records across one or all workspaces under `workspacesRoot`.
   * Pass `files` to read only specific relative filenames (for example `['FLOW.md', 'logs.txt']`).
   */
  async *iterateArtifacts(
    filter: LocalArtifactIterateFilter = {},
  ): AsyncGenerator<LocalArtifactDetail> {
    const workspaceKeys = filter.workspaceKey
      ? [filter.workspaceKey]
      : await this.listWorkspaceKeys()
    const kinds = filter.kind ? [filter.kind] : ALL_KINDS

    for (const workspaceKey of workspaceKeys) {
      const wsDir = await resolveLocalWorkspaceDir(this.workspacesRoot, workspaceKey)
      if (!wsDir) continue

      const repoNames = await readdirOrEmpty(wsDir)
      for (const repoSlug of repoNames) {
        if (filter.repoSlug && repoSlug !== filter.repoSlug) continue
        const repoDir = join(wsDir, repoSlug)
        if (!(await isDirectory(repoDir))) continue

        for (const kind of kinds) {
          const kindDir = join(repoDir, artifactKindToDir(kind))
          if (!(await isDirectory(kindDir))) continue

          const slugs = await readdirOrEmpty(kindDir)
          for (const slug of slugs) {
            const artifactDir = join(kindDir, slug)
            if (!(await isDirectory(artifactDir))) continue
            const detail = await readArtifactFromDir(
              artifactDir,
              workspaceKey,
              kind,
              repoSlug,
              slug,
              filter.files,
            )
            if (detail && detail.files.length > 0) {
              yield detail
            }
          }
        }
      }
    }
  }

  /** Scan `<workspacesRoot>/<workspaceKey>` and return matching local artifact summaries. */
  async listArtifacts(
    workspaceKey: string,
    filter: LocalArtifactFilter = {},
  ): Promise<LocalArtifactSummary[]> {
    const wsDir = await resolveLocalWorkspaceDir(this.workspacesRoot, workspaceKey)
    if (!wsDir) return []

    const repoEntries = await readdir(wsDir, { withFileTypes: true })
    const kinds = filter.kind ? [filter.kind] : ALL_KINDS
    const results: LocalArtifactSummary[] = []

    for (const repoEntry of repoEntries) {
      if (!repoEntry.isDirectory()) continue
      const repoSlug = repoEntry.name
      if (filter.repoSlug && repoSlug !== filter.repoSlug) continue

      for (const kind of kinds) {
        const kindDir = join(wsDir, repoSlug, artifactKindToDir(kind))
        const kindStat = await lstatOrNull(kindDir)
        if (!kindStat?.isDirectory()) continue

        const slugEntries = await readdir(kindDir, { withFileTypes: true })
        for (const slugEntry of slugEntries) {
          if (!slugEntry.isDirectory()) continue
          const slug = slugEntry.name
          const artifactDir = join(kindDir, slug)
          const files = await collectRelativeFiles(artifactDir)
          if (files.length === 0) continue

          const primaryPath = join(artifactDir, PRIMARY_DOC_BY_KIND[kind])
          const primaryText = (await readTextOrNull(primaryPath)) ?? ''
          const meta = parseArtifactMarkdownMeta(primaryText, slug)
          const dirStat = await stat(artifactDir)

          if (filter.status && meta.status?.toLowerCase() !== filter.status.toLowerCase()) {
            continue
          }
          const q = filter.query?.trim().toLowerCase()
          if (q && !meta.title.toLowerCase().includes(q) && !slug.toLowerCase().includes(q)) {
            continue
          }

          results.push({
            id: `local:${workspaceKey}:${repoSlug}:${kind}:${slug}`,
            workspaceKey,
            repoSlug,
            kind,
            slug,
            title: meta.title,
            status: meta.status,
            createdByUserId: null,
            updatedAt: dirStat.mtime.toISOString(),
            fileCount: files.length,
          })
        }
      }
    }

    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /** Read full file contents for one local artifact directory. */
  async readArtifact(
    workspaceKey: string,
    kind: StorageArtifactKind,
    repoSlug: string,
    slug: string,
    includeFiles?: readonly string[],
  ): Promise<LocalArtifactDetail | null> {
    const wsDir = await resolveLocalWorkspaceDir(this.workspacesRoot, workspaceKey)
    if (!wsDir) return null
    const artifactDir = join(wsDir, repoSlug, artifactKindToDir(kind), slug)
    return await readArtifactFromDir(artifactDir, workspaceKey, kind, repoSlug, slug, includeFiles)
  }
}

/** Local filesystem artifact store entry point (`difflab-storage/local`). */
export const localStore = {
  open: (workspacesRoot: string): LocalStore => LocalStore.open(workspacesRoot),
  parseMarkdownMeta: parseArtifactMarkdownMeta,
} as const

// Helpers ---------------------------------------------------------------------
async function resolveLocalWorkspaceDir(
  workspacesRoot: string,
  workspaceKey: string,
): Promise<string | null> {
  const primary = join(workspacesRoot, workspaceKey)
  if ((await lstatOrNull(primary))?.isDirectory()) return primary
  const legacy = join(dirname(workspacesRoot), 'projects', workspaceKey)
  if ((await lstatOrNull(legacy))?.isDirectory()) return legacy
  return null
}

async function readArtifactFromDir(
  artifactDir: string,
  workspaceKey: string,
  kind: StorageArtifactKind,
  repoSlug: string,
  slug: string,
  includeFiles?: readonly string[],
): Promise<LocalArtifactDetail | null> {
  const dirStat = await lstatOrNull(artifactDir)
  if (!dirStat?.isDirectory()) return null

  const relativePaths = includeFiles ? [...includeFiles] : await collectRelativeFiles(artifactDir)
  const files: Array<{ relativePath: string; content: string; sizeBytes: number }> = []
  const primaryDoc = PRIMARY_DOC_BY_KIND[kind]
  let primaryText = ''
  let primaryUpdatedAt: string | null = null

  for (const relativePath of relativePaths) {
    assertSafeRelativePath(relativePath)
    const fullPath = join(artifactDir, relativePath)
    const fileLstat = await lstatOrNull(fullPath)
    if (!fileLstat || !fileLstat.isFile()) continue
    const content = await readFile(fullPath, 'utf8')
    if (relativePath === primaryDoc) {
      primaryText = content
      const fileStat = await statOrNull(fullPath)
      primaryUpdatedAt = fileStat?.mtime.toISOString() ?? null
    }
    files.push({
      relativePath,
      content,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
    })
  }

  const meta = parseArtifactMarkdownMeta(primaryText, slug)
  return {
    id: `local:${workspaceKey}:${repoSlug}:${kind}:${slug}`,
    workspaceKey,
    repoSlug,
    kind,
    slug,
    title: meta.title,
    status: meta.status,
    createdByUserId: null,
    updatedAt: primaryUpdatedAt ?? dirStat.mtime.toISOString(),
    fileCount: files.length,
    files,
  }
}

async function collectRelativeFiles(rootDir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(rootDir, prefix), { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...(await collectRelativeFiles(rootDir, rel)))
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
  return out.sort()
}
