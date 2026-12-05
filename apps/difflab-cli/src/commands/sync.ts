import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createDifflabClient, type DifflabClient } from 'difflab-client-ts'
import { loadDifflabConfig, readRepoConfig } from 'difflab-config'
import { lstatOrNull } from 'utils/fsx'
import { canonicalGitUrl, discoverGitRepository, repositorySlug } from 'utils/gitx'
import { DifflabError } from '../errors.js'

// Constants -------------------------------------------------------------------
const MAX_SYNC_FILE_BYTES = 10 * 1024 * 1024
const SYNC_MANIFEST_FILE = '.sync-manifest.json'

const KIND_DIRS: ReadonlyArray<{
  kind: 'plan' | 'flow' | 'review' | 'explore'
  dir: string
  primaryDoc: string
}> = [
  { kind: 'plan', dir: 'plans', primaryDoc: 'PLAN.md' },
  { kind: 'flow', dir: 'flows', primaryDoc: 'FLOW.md' },
  { kind: 'review', dir: 'reviews', primaryDoc: 'REVIEW.md' },
  { kind: 'explore', dir: 'explore', primaryDoc: 'SUMMARY.md' },
]

// Types -----------------------------------------------------------------------
/** Options for `runDifflabSync`. */
export type SyncCommandOptions = {
  home?: string
  cwd?: string
  org?: string
  dryRun?: boolean
  prefer?: 'local' | 'remote'
  json?: boolean
  client?: DifflabClient
  clientVersion?: string
  write: (message: string) => void
}

type ScannedFile = {
  kind: 'plan' | 'flow' | 'review' | 'explore'
  slug: string
  relativePath: string
  fullPath: string
  sha256: string
  sizeBytes: number
  bytes: Buffer
}

// API -------------------------------------------------------------------------
/** Run bare two-way `.difflab/` artifact sync scoped to the caller's user subtree. */
export async function runDifflabSync(options: SyncCommandOptions): Promise<void> {
  const { write } = options
  const config = loadDifflabConfig({ home: options.home })

  if (!options.client && !config.remote) {
    if (options.json) {
      write(
        JSON.stringify({
          mode: 'local',
          synced: false,
          message: 'Local mode has no remote sync configured.',
        }),
      )
    } else {
      write('Local mode has no remote sync configured.')
    }
    return
  }

  const cwd = options.cwd ?? process.cwd()
  const git = discoverGitRepository(cwd)
  const repoConfig = await readRepoConfig(git.root)
  if (!repoConfig) {
    throw new DifflabError(
      `Missing difflab.yaml in ${git.root}. Run \`difflab init <workspace>\` first.`,
    )
  }
  const workspaceKey = repoConfig.workspace.id
  const repoSlug = repositorySlug(canonicalGitUrl(git.originUrl))
  const storeLink = join(git.root, '.difflab')
  const storeStat = await lstatOrNull(storeLink)
  if (!storeStat) {
    throw new DifflabError(
      `Missing .difflab store at ${storeLink}. Run \`difflab init ${workspaceKey}\` first.`,
    )
  }
  const storeRoot = await realpath(storeLink)

  const organizationId = options.org?.trim() || config.remote?.organizationId
  if (!options.client && !organizationId) {
    throw new DifflabError(
      'Organization handle or ID is required for remote sync in non-interactive mode. Pass --org <handle> or set DIFFLAB_ORG.',
    )
  }

  const userIdHeader = process.env.DIFFLAB_USER_ID?.trim()
  const customFetch = (async (input: string | URL | Request, init?: RequestInit) => {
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
      { fetch: customFetch },
    )

  const scanned = await scanLocalStore(storeRoot)
  const baseManifest = await readSyncManifest(storeRoot)

  const plan = client.unwrap(
    await client.raw.POST('/api/workspaces/{key}/sync/plan', {
      params: { path: { key: workspaceKey } },
      body: {
        repoSlug,
        prefer: options.prefer,
        files: scanned.map((file) => {
          const id = `${file.kind}/${file.slug}/${file.relativePath}`
          return {
            kind: file.kind,
            slug: file.slug,
            relativePath: file.relativePath,
            sha256: file.sha256,
            sizeBytes: file.sizeBytes,
            ...(baseManifest[id] ? { baseSha256: baseManifest[id] } : {}),
          }
        }),
      },
    }),
  )

  if (options.dryRun) {
    const summary = {
      dryRun: true,
      workspaceKey,
      repoSlug,
      uploads: plan.uploads.length,
      downloads: plan.downloads.length,
      conflicts: plan.conflicts.length,
      unchanged: plan.unchanged.length,
    }
    if (options.json) {
      write(JSON.stringify(summary))
    } else {
      write(
        `Sync dry-run (${workspaceKey}/${repoSlug}): ${summary.uploads} upload(s), ${summary.downloads} download(s), ${summary.conflicts} conflict(s), ${summary.unchanged} unchanged.`,
      )
    }
    return
  }

  if (plan.conflicts.length > 0) {
    const paths = plan.conflicts.map((c) => `  - ${c.kind}/${c.slug}/${c.relativePath}`).join('\n')
    throw new DifflabError(
      `Sync aborted due to two-sided conflicts (re-run with --prefer local or --prefer remote):\n${paths}`,
    )
  }

  const scannedById = new Map(scanned.map((f) => [`${f.kind}/${f.slug}/${f.relativePath}`, f]))

  // 1. Upload local changes directly to presigned URLs
  const uploadedArtifactKeys = new Set<string>()
  for (const upload of plan.uploads) {
    const id = `${upload.kind}/${upload.slug}/${upload.relativePath}`
    const localFile = scannedById.get(id)
    if (!localFile) continue
    const putRes = await fetch(upload.url, {
      method: 'PUT',
      headers: upload.headers,
      body: new Uint8Array(localFile.bytes),
    })
    if (!putRes.ok) {
      throw new DifflabError(`Failed to upload ${id}: HTTP ${putRes.status}`)
    }
    uploadedArtifactKeys.add(`${upload.kind}:${upload.slug}`)
  }

  // 2. Download remote changes atomically to sibling temp files
  const nextManifest: Record<string, string> = { ...baseManifest }
  for (const file of scanned) {
    nextManifest[`${file.kind}/${file.slug}/${file.relativePath}`] = file.sha256
  }

  for (const download of plan.downloads) {
    const getRes = await fetch(download.url, { headers: download.headers })
    if (!getRes.ok) {
      throw new DifflabError(
        `Failed to download ${download.kind}/${download.slug}/${download.relativePath}: HTTP ${getRes.status}`,
      )
    }
    const bytes = Buffer.from(await getRes.arrayBuffer())
    const kindDir = KIND_DIRS.find((k) => k.kind === download.kind)!.dir
    const targetPath = join(storeRoot, kindDir, download.slug, download.relativePath)
    await writeFileAtomic(targetPath, bytes)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    nextManifest[`${download.kind}/${download.slug}/${download.relativePath}`] = sha256
  }

  // 3. Commit uploaded artifact manifests to PostgreSQL index
  if (uploadedArtifactKeys.size > 0) {
    const artifactsToCommit = []
    for (const pair of uploadedArtifactKeys) {
      const [kind, slug] = pair.split(':') as [ScannedFile['kind'], string]
      const files = scanned.filter((f) => f.kind === kind && f.slug === slug)
      const primaryDoc = KIND_DIRS.find((k) => k.kind === kind)!.primaryDoc
      const primaryFile = files.find((f) => f.relativePath === primaryDoc)
      const primaryText = primaryFile ? primaryFile.bytes.toString('utf8') : ''
      const titleMatch = primaryText.match(/^#\s+(.+)$/m)
      const statusMatch = primaryText.match(/^-\s+\*\*Status:\*\*\s*(.+)$/im)

      artifactsToCommit.push({
        kind,
        slug,
        title: titleMatch?.[1]?.trim() || slug,
        status: statusMatch?.[1]?.trim() || null,
        files: files.map((f) => ({
          relativePath: f.relativePath,
          sha256: f.sha256,
          sizeBytes: f.sizeBytes,
        })),
      })
    }

    client.unwrap(
      await client.raw.POST('/api/workspaces/{key}/sync/commit', {
        params: { path: { key: workspaceKey } },
        body: { repoSlug, artifacts: artifactsToCommit },
      }),
    )
  }

  await writeSyncManifest(storeRoot, nextManifest)

  const summary = {
    dryRun: false,
    workspaceKey,
    repoSlug,
    uploaded: plan.uploads.length,
    downloaded: plan.downloads.length,
    unchanged: plan.unchanged.length,
  }
  if (options.json) {
    write(JSON.stringify(summary))
  } else {
    write(
      `Synced ${workspaceKey}/${repoSlug}: ${summary.uploaded} uploaded, ${summary.downloaded} downloaded, ${summary.unchanged} unchanged.`,
    )
  }
}

// Helpers ---------------------------------------------------------------------
async function scanLocalStore(storeRoot: string): Promise<ScannedFile[]> {
  const results: ScannedFile[] = []
  for (const { kind, dir } of KIND_DIRS) {
    const kindPath = join(storeRoot, dir)
    const kindStat = await lstatOrNull(kindPath)
    if (!kindStat?.isDirectory()) continue

    const slugEntries = await readdir(kindPath, { withFileTypes: true })
    for (const slugEntry of slugEntries) {
      if (!slugEntry.isDirectory() || slugEntry.isSymbolicLink()) continue
      const slug = slugEntry.name
      const artifactRoot = join(kindPath, slug)
      await walkArtifactFiles(storeRoot, artifactRoot, kind, slug, '', results)
    }
  }
  return results
}

async function walkArtifactFiles(
  storeRoot: string,
  artifactRoot: string,
  kind: ScannedFile['kind'],
  slug: string,
  relPrefix: string,
  out: ScannedFile[],
): Promise<void> {
  const currentDir = join(artifactRoot, relPrefix)
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    const fullPath = join(artifactRoot, rel)
    if (entry.isSymbolicLink()) {
      try {
        const resolved = await realpath(fullPath)
        if (!resolved.startsWith(`${storeRoot}/`)) continue
      } catch {
        continue
      }
    }
    if (entry.isDirectory()) {
      await walkArtifactFiles(storeRoot, artifactRoot, kind, slug, rel, out)
      continue
    }
    if (!entry.isFile()) continue
    const info = await stat(fullPath)
    if (info.size > MAX_SYNC_FILE_BYTES) {
      throw new DifflabError(
        `Refusing to sync file larger than 10 MiB: ${kind}/${slug}/${rel} (${info.size} bytes)`,
      )
    }
    const bytes = await readFile(fullPath)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    out.push({
      kind,
      slug,
      relativePath: rel,
      fullPath,
      sha256,
      sizeBytes: bytes.byteLength,
      bytes,
    })
  }
}

async function readSyncManifest(storeRoot: string): Promise<Record<string, string>> {
  try {
    const raw = await readFile(join(storeRoot, SYNC_MANIFEST_FILE), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>
    }
    return {}
  } catch {
    return {}
  }
}

async function writeSyncManifest(
  storeRoot: string,
  manifest: Record<string, string>,
): Promise<void> {
  const target = join(storeRoot, SYNC_MANIFEST_FILE)
  await writeFileAtomic(target, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'))
}

async function writeFileAtomic(targetPath: string, bytes: Buffer): Promise<void> {
  const resolved = resolve(targetPath)
  await mkdir(dirname(resolved), { recursive: true })
  const tmp = `${resolved}.tmp.${process.pid}.${Date.now()}`
  await writeFile(tmp, bytes)
  try {
    await rename(tmp, resolved)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}
