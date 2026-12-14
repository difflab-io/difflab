import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ArtifactKind } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { artifactKindToDir, assertSafeRelativePath } from './keys.js'

// Constants -------------------------------------------------------------------
const ALL_KINDS: readonly ArtifactKind[] = [
  'plan',
  'flow',
  'review',
  'explore',
  'blame',
  'rootcause',
]

const PRIMARY_DOC_BY_KIND: Record<ArtifactKind, string> = {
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
  readonly kind?: ArtifactKind
  readonly repoSlug?: string
  readonly status?: string
  readonly query?: string
}

/** Summary metadata for one artifact scanned from local `$DIFFLAB_HOME/workspaces/`. */
export type LocalArtifactSummary = {
  readonly id: string
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly kind: ArtifactKind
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
          const primaryText = await readFile(primaryPath, 'utf8').catch(() => '')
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
    kind: ArtifactKind,
    repoSlug: string,
    slug: string,
  ): Promise<LocalArtifactDetail | null> {
    const wsDir = await resolveLocalWorkspaceDir(this.workspacesRoot, workspaceKey)
    if (!wsDir) return null
    const artifactDir = join(wsDir, repoSlug, artifactKindToDir(kind), slug)
    const dirStat = await lstatOrNull(artifactDir)
    if (!dirStat?.isDirectory()) return null

    const relativePaths = await collectRelativeFiles(artifactDir)
    const files: Array<{ relativePath: string; content: string; sizeBytes: number }> = []
    let primaryText = ''

    for (const relativePath of relativePaths) {
      assertSafeRelativePath(relativePath)
      const fullPath = join(artifactDir, relativePath)
      const content = await readFile(fullPath, 'utf8')
      if (relativePath === PRIMARY_DOC_BY_KIND[kind]) {
        primaryText = content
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
      updatedAt: dirStat.mtime.toISOString(),
      fileCount: files.length,
      files,
    }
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
