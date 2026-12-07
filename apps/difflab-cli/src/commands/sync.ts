import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createDifflabClient, DifflabApiError, type DifflabClient } from 'difflab-client-ts'
import { loadDifflabConfig, validateWorkspaceKey, workspaceKeySchema } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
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
  workspace?: string
  repo?: string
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

type SyncTarget = {
  workspaceKey: string
  repoSlug: string
  storeRoot: string
  hasLocalDir: boolean
}

type LocalWorkspaceMeta = {
  name: string
  remoteUrlsBySlug: Map<string, string>
}

type TargetDryRunSummary = {
  workspaceKey: string
  repoSlug: string
  uploads: number
  downloads: number
  conflicts: number
  unchanged: number
}

type TargetSyncSummary = {
  workspaceKey: string
  repoSlug: string
  uploaded: number
  downloaded: number
  conflicts: number
  unchanged: number
}

type SyncConflictEntry = {
  workspaceKey: string
  repoSlug: string
  kind: ScannedFile['kind']
  slug: string
  relativePath: string
}

// API -------------------------------------------------------------------------
/** Run two-way sync across the global `~/.difflab/workspaces` store (optionally filtered by `--workspace` / `--repo`). */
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

  const organizationId = options.org?.trim() || config.remote?.organizationId
  if (!options.client && !organizationId) {
    throw new DifflabError(
      'Organization handle or ID is required for remote sync. Run `difflab login`, pass --org <handle>, or set DIFFLAB_ORG.',
    )
  }

  const workspaceFilter = options.workspace?.trim()
    ? validateWorkspaceKey(options.workspace.trim())
    : null
  const repoFilter = options.repo?.trim() || null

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

  const workspacesRoot = config.paths.workspaces
  const localMetaByKey = await readLocalWorkspaceMetadata(config.paths.root)
  const localTargets = await discoverLocalTargets(workspacesRoot)

  const remoteList = client.unwrap(await client.raw.GET('/api/workspaces'))
  const remoteWorkspacesByKey = new Map(remoteList.workspaces.map((ws) => [ws.key, ws]))

  const targetsById = new Map<string, SyncTarget>()
  for (const target of localTargets) {
    targetsById.set(`${target.workspaceKey}/${target.repoSlug}`, target)
  }
  for (const ws of remoteList.workspaces) {
    for (const remote of ws.gitRemotes) {
      const id = `${ws.key}/${remote.slug}`
      if (!targetsById.has(id)) {
        targetsById.set(id, {
          workspaceKey: ws.key,
          repoSlug: remote.slug,
          storeRoot: join(workspacesRoot, ws.key, remote.slug),
          hasLocalDir: false,
        })
      }
    }
  }

  const targets = Array.from(targetsById.values())
    .filter((target) => !workspaceFilter || target.workspaceKey === workspaceFilter)
    .filter((target) => !repoFilter || matchesRepoFilter(target.repoSlug, repoFilter))
    .sort((a, b) =>
      `${a.workspaceKey}/${a.repoSlug}`.localeCompare(`${b.workspaceKey}/${b.repoSlug}`),
    )

  if (targets.length === 0) {
    if (options.json) {
      write(
        JSON.stringify(
          options.dryRun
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

  // Group targets by workspace to auto-create missing remote workspaces and link missing repos
  const targetsByWorkspace = new Map<string, SyncTarget[]>()
  for (const target of targets) {
    const list = targetsByWorkspace.get(target.workspaceKey) ?? []
    list.push(target)
    targetsByWorkspace.set(target.workspaceKey, list)
  }

  const workspacesCreated: string[] = []
  const workspacesToCreate: string[] = []

  for (const [workspaceKey, wsTargets] of targetsByWorkspace) {
    const existingRemote = remoteWorkspacesByKey.get(workspaceKey)
    const meta = localMetaByKey.get(workspaceKey)
    if (!existingRemote) {
      if (options.dryRun) {
        workspacesToCreate.push(workspaceKey)
        continue
      }
      const repositoryUrls = collectRepositoryUrls(wsTargets, meta)
      try {
        const created = client.unwrap(
          await client.raw.POST('/api/workspaces', {
            body: {
              key: workspaceKey,
              name: meta?.name || workspaceKey,
              visibility: 'private',
              repositoryUrls,
            },
          }),
        )
        remoteWorkspacesByKey.set(workspaceKey, created.workspace)
        workspacesCreated.push(workspaceKey)
      } catch (error) {
        if (error instanceof DifflabApiError && error.status === 409) {
          const refreshed = client.unwrap(
            await client.raw.GET('/api/workspaces/{key}', {
              params: { path: { key: workspaceKey } },
            }),
          )
          remoteWorkspacesByKey.set(workspaceKey, refreshed.workspace)
        } else {
          throw error
        }
      }
      continue
    }

    if (!options.dryRun) {
      const existingSlugs = new Set(existingRemote.gitRemotes.map((r) => r.slug))
      for (const target of wsTargets) {
        if (existingSlugs.has(target.repoSlug)) continue
        const remoteUrl =
          meta?.remoteUrlsBySlug.get(target.repoSlug) ?? inferRemoteUrlFromSlug(target.repoSlug)
        if (!remoteUrl) continue
        try {
          await client.raw.POST('/api/workspaces/{key}/repositories', {
            params: { path: { key: workspaceKey } },
            body: { remoteUrl },
          })
          existingSlugs.add(target.repoSlug)
        } catch (error) {
          if (!(error instanceof DifflabApiError && error.status === 409)) {
            throw error
          }
        }
      }
    }
  }

  if (options.dryRun) {
    const targetSummaries: TargetDryRunSummary[] = []
    for (const target of targets) {
      const scanned = target.hasLocalDir ? await scanLocalStore(target.storeRoot) : []
      if (!remoteWorkspacesByKey.has(target.workspaceKey)) {
        targetSummaries.push({
          workspaceKey: target.workspaceKey,
          repoSlug: target.repoSlug,
          uploads: scanned.length,
          downloads: 0,
          conflicts: 0,
          unchanged: 0,
        })
        continue
      }
      const baseManifest = target.hasLocalDir ? await readSyncManifest(target.storeRoot) : {}
      const plan = client.unwrap(
        await client.raw.POST('/api/workspaces/{key}/sync/plan', {
          params: { path: { key: target.workspaceKey } },
          body: {
            repoSlug: target.repoSlug,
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
      targetSummaries.push({
        workspaceKey: target.workspaceKey,
        repoSlug: target.repoSlug,
        uploads: plan.uploads.length,
        downloads: plan.downloads.length,
        conflicts: plan.conflicts.length,
        unchanged: plan.unchanged.length,
      })
    }

    const totalUploads = targetSummaries.reduce((acc, item) => acc + item.uploads, 0)
    const totalDownloads = targetSummaries.reduce((acc, item) => acc + item.downloads, 0)
    const totalConflicts = targetSummaries.reduce((acc, item) => acc + item.conflicts, 0)
    const totalUnchanged = targetSummaries.reduce((acc, item) => acc + item.unchanged, 0)
    const summary = {
      dryRun: true,
      uploads: totalUploads,
      downloads: totalDownloads,
      conflicts: totalConflicts,
      unchanged: totalUnchanged,
      workspacesToCreate,
      targets: targetSummaries,
    }
    if (options.json) {
      write(JSON.stringify(summary))
    } else {
      for (const item of targetSummaries) {
        write(
          `Sync dry-run (${item.workspaceKey}/${item.repoSlug}): ${item.uploads} upload(s), ${item.downloads} download(s), ${item.conflicts} conflict(s), ${item.unchanged} unchanged.`,
        )
      }
      if (workspacesToCreate.length > 0) {
        write(`Workspaces to create on remote: ${workspacesToCreate.join(', ')}`)
      }
    }
    return
  }

  const targetSummaries: TargetSyncSummary[] = []
  const allConflicts: SyncConflictEntry[] = []
  for (const target of targets) {
    const result = await syncSingleTarget(client, target, options.prefer)
    targetSummaries.push(result.summary)
    allConflicts.push(...result.conflicts)
  }

  const totalUploaded = targetSummaries.reduce((acc, item) => acc + item.uploaded, 0)
  const totalDownloaded = targetSummaries.reduce((acc, item) => acc + item.downloaded, 0)
  const totalUnchanged = targetSummaries.reduce((acc, item) => acc + item.unchanged, 0)
  const summary = {
    dryRun: false,
    uploaded: totalUploaded,
    downloaded: totalDownloaded,
    conflicts: allConflicts.length,
    unchanged: totalUnchanged,
    workspacesCreated,
    targets: targetSummaries,
  }

  if (options.json) {
    write(JSON.stringify(summary))
  } else {
    if (workspacesCreated.length > 0) {
      write(`Created remote workspace(s): ${workspacesCreated.join(', ')}`)
    }
    for (const item of targetSummaries) {
      const conflictSuffix = item.conflicts > 0 ? `, ${item.conflicts} conflict(s) preserved` : ''
      write(
        `Synced ${item.workspaceKey}/${item.repoSlug}: ${item.uploaded} uploaded, ${item.downloaded} downloaded, ${item.unchanged} unchanged${conflictSuffix}.`,
      )
    }
  }

  if (allConflicts.length > 0) {
    const paths = allConflicts
      .map((c) => `  - ${c.workspaceKey}/${c.repoSlug}: ${c.kind}/${c.slug}/${c.relativePath}`)
      .join('\n')
    throw new DifflabError(
      `Sync preserved both sides for two-sided conflicts (re-run with --prefer local or --prefer remote):\n${paths}`,
    )
  }
}

// Helpers ---------------------------------------------------------------------
async function syncSingleTarget(
  client: DifflabClient,
  target: SyncTarget,
  prefer?: 'local' | 'remote',
): Promise<{ summary: TargetSyncSummary; conflicts: SyncConflictEntry[] }> {
  const { workspaceKey, repoSlug, storeRoot } = target
  const scanned = target.hasLocalDir ? await scanLocalStore(storeRoot) : []
  const baseManifest = target.hasLocalDir ? await readSyncManifest(storeRoot) : {}

  const plan = client.unwrap(
    await client.raw.POST('/api/workspaces/{key}/sync/plan', {
      params: { path: { key: workspaceKey } },
      body: {
        repoSlug,
        prefer,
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

  if (plan.conflicts.length > 0) {
    return {
      summary: {
        workspaceKey,
        repoSlug,
        uploaded: 0,
        downloaded: 0,
        conflicts: plan.conflicts.length,
        unchanged: plan.unchanged.length,
      },
      conflicts: plan.conflicts.map((c) => ({
        workspaceKey,
        repoSlug,
        kind: c.kind,
        slug: c.slug,
        relativePath: c.relativePath,
      })),
    }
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

  if (target.hasLocalDir || plan.downloads.length > 0 || Object.keys(nextManifest).length > 0) {
    await writeSyncManifest(storeRoot, nextManifest)
  }

  return {
    summary: {
      workspaceKey,
      repoSlug,
      uploaded: plan.uploads.length,
      downloaded: plan.downloads.length,
      conflicts: 0,
      unchanged: plan.unchanged.length,
    },
    conflicts: [],
  }
}

async function discoverLocalTargets(workspacesRoot: string): Promise<SyncTarget[]> {
  const rootStat = await lstatOrNull(workspacesRoot)
  if (!rootStat?.isDirectory()) return []

  const results: SyncTarget[] = []
  const workspaceEntries = await readdir(workspacesRoot, { withFileTypes: true })
  for (const wsEntry of workspaceEntries) {
    if (!wsEntry.isDirectory() || wsEntry.name.startsWith('.')) continue
    const parsedKey = workspaceKeySchema.safeParse(wsEntry.name)
    if (!parsedKey.success) continue
    const workspaceKey = parsedKey.data
    const wsDir = join(workspacesRoot, wsEntry.name)
    const repoEntries = await readdir(wsDir, { withFileTypes: true })
    for (const repoEntry of repoEntries) {
      if (!repoEntry.isDirectory() || repoEntry.name.startsWith('.')) continue
      results.push({
        workspaceKey,
        repoSlug: repoEntry.name,
        storeRoot: join(wsDir, repoEntry.name),
        hasLocalDir: true,
      })
    }
  }
  return results
}

async function readLocalWorkspaceMetadata(
  stateRoot: string,
): Promise<Map<string, LocalWorkspaceMeta>> {
  const meta = new Map<string, LocalWorkspaceMeta>()
  const dbPath = join(stateRoot, 'local.sqlite')
  const dbStat = await lstatOrNull(dbPath)
  if (!dbStat?.isFile()) return meta

  let db: DifflabDb | null = null
  try {
    db = await DifflabDb.open({ mode: 'local', stateDir: stateRoot })
    const workspaces = await db.workspaces.listWorkspaces({ organizationId: 'local', userId: null })
    for (const ws of workspaces) {
      const remoteUrlsBySlug = new Map<string, string>()
      for (const remote of ws.gitRemotes) {
        remoteUrlsBySlug.set(remote.slug, remote.remoteUrl)
      }
      meta.set(ws.key, { name: ws.name, remoteUrlsBySlug })
    }
  } catch {
    // Local SQLite metadata is optional; fall back to directory names and inferred URLs.
  } finally {
    if (db) await db.close().catch(() => undefined)
  }
  return meta
}

function collectRepositoryUrls(targets: SyncTarget[], meta?: LocalWorkspaceMeta): string[] {
  const urls = new Set<string>()
  for (const target of targets) {
    const url =
      meta?.remoteUrlsBySlug.get(target.repoSlug) ?? inferRemoteUrlFromSlug(target.repoSlug)
    if (url) urls.add(url)
  }
  return Array.from(urls)
}

function inferRemoteUrlFromSlug(repoSlug: string): string | null {
  const parts = repoSlug.split('--').filter(Boolean)
  if (parts.length < 3) return null
  const [host, ...pathParts] = parts
  if (!host || !host.includes('.')) return null
  return `https://${host}/${pathParts.join('/')}`
}

function matchesRepoFilter(repoSlug: string, filter: string): boolean {
  const normalizedSlug = repoSlug.toLowerCase()
  const normalizedFilter = filter
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\.git$/, '')
  if (normalizedSlug === normalizedFilter) return true
  const slugifiedFilter = normalizedFilter.replace(/\//g, '--')
  if (normalizedSlug === slugifiedFilter) return true
  return normalizedSlug.endsWith(`--${slugifiedFilter}`)
}

async function scanLocalStore(storeRoot: string): Promise<ScannedFile[]> {
  const results: ScannedFile[] = []
  for (const { kind, dir } of KIND_DIRS) {
    const kindPath = join(storeRoot, dir)
    const kindStat = await lstatOrNull(kindPath)
    if (!kindStat?.isDirectory()) continue

    const slugEntries = await readdir(kindPath, { withFileTypes: true })
    for (const slugEntry of slugEntries) {
      if (
        !slugEntry.isDirectory() ||
        slugEntry.isSymbolicLink() ||
        slugEntry.name.startsWith('.')
      ) {
        continue
      }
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
    if (entry.name.startsWith('.')) continue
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
