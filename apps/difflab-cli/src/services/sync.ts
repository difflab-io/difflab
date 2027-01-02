import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DifflabApiError, type DifflabClient } from 'difflab-client-ts'
import { resolveDifflabPaths } from 'difflab-config'
import {
  backfillLocalFlowRuns,
  DifflabDb,
  AttributionModel,
  FlowRunModel,
  type FlowRun,
} from 'difflab-db'
import { parseArtifactMarkdownMeta } from 'difflab-templates'
import { lstatOrNull } from 'utils/fsx'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { DifflabError } from '../errors.js'
import type { RemoteWorkspaceRecord, SyncTarget, WorkspaceService } from './workspace.js'

// Constants -------------------------------------------------------------------
const MAX_SYNC_FILE_BYTES = 10 * 1024 * 1024
const SYNC_MANIFEST_FILE = '.sync-manifest.json'
const SAFE_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const IGNORED_ARTIFACT_DIRS = new Set(['__pycache__', 'node_modules'])

const KIND_DIRS: ReadonlyArray<{
  kind: 'plan' | 'flow' | 'review' | 'explore' | 'blame' | 'rootcause' | 'batch'
  dir: string
  primaryDoc: string
}> = [
  { kind: 'plan', dir: 'plans', primaryDoc: 'PLAN.md' },
  { kind: 'flow', dir: 'flows', primaryDoc: 'FLOW.md' },
  { kind: 'review', dir: 'reviews', primaryDoc: 'REVIEW.md' },
  { kind: 'explore', dir: 'explore', primaryDoc: 'SUMMARY.md' },
  { kind: 'blame', dir: 'blames', primaryDoc: 'BLAME.md' },
  { kind: 'rootcause', dir: 'rootcauses', primaryDoc: 'ROOTCAUSE.md' },
  { kind: 'batch', dir: 'batches', primaryDoc: 'BATCH.md' },
]

// Types -----------------------------------------------------------------------
/** Per-target summary returned by a dry-run sync plan. */
export type TargetDryRunSummary = {
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly uploads: number
  readonly downloads: number
  readonly conflicts: number
  readonly unchanged: number
}

/** Per-target summary returned by a completed sync pass. */
export type TargetSyncSummary = {
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly uploaded: number
  readonly downloaded: number
  readonly skipped: number
  readonly conflicts: number
  readonly unchanged: number
}

/** A two-sided conflict entry preserved during sync. */
export type SyncConflictEntry = {
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly kind: ScannedFile['kind']
  readonly slug: string
  readonly relativePath: string
}

/** Result returned by `ArtifactSyncService.syncAll`. */
export type SyncAllResult =
  | {
      readonly empty: true
      readonly dryRun: boolean
    }
  | {
      readonly empty: false
      readonly dryRun: true
      readonly uploads: number
      readonly downloads: number
      readonly conflicts: number
      readonly unchanged: number
      readonly workspacesToCreate: string[]
      readonly targets: TargetDryRunSummary[]
    }
  | {
      readonly empty: false
      readonly dryRun: false
      readonly uploaded: number
      readonly downloaded: number
      readonly skipped: number
      readonly conflicts: number
      readonly unchanged: number
      readonly workspacesCreated: string[]
      readonly targets: TargetSyncSummary[]
      readonly conflictEntries: SyncConflictEntry[]
    }

/** Options for `ArtifactSyncService`. */
export type ArtifactSyncServiceOptions = {
  readonly client: DifflabClient
  readonly workspaces: WorkspaceService
  readonly logger?: ILogLayer
}

/** Input options for `ArtifactSyncService.syncAll`. */
export type SyncAllInput = {
  readonly workspaceFilter?: string | null
  readonly repoFilter?: string | null
  readonly dryRun?: boolean
  readonly prefer?: 'local' | 'remote'
}

type ScannedFile = {
  kind: 'plan' | 'flow' | 'review' | 'explore' | 'blame' | 'rootcause' | 'batch'
  slug: string
  relativePath: string
  fullPath: string
  sha256: string
  sizeBytes: number
  bytes: Buffer
}

// API -------------------------------------------------------------------------
/** Service orchestrating two-way artifact scanning, planning, presigned transfers, and commit. */
export class ArtifactSyncService {
  private readonly client: DifflabClient
  private readonly workspaces: WorkspaceService
  private readonly logger: ILogLayer

  /** Construct an `ArtifactSyncService` with injected API client, workspace service, and logger. */
  constructor(options: ArtifactSyncServiceOptions) {
    this.client = options.client
    this.workspaces = options.workspaces
    this.logger = options.logger ?? createAppLogger(['difflab', 'cli', 'sync'])
  }

  /** Create an `ArtifactSyncService` instance with explicit options. */
  static withOptions(options: ArtifactSyncServiceOptions): ArtifactSyncService {
    return new ArtifactSyncService(options)
  }

  /** Run a full or dry-run two-way sync across all matching workspace/repository targets. */
  async syncAll(input: SyncAllInput = {}): Promise<SyncAllResult> {
    const dryRun = Boolean(input.dryRun)
    const [localMetaByKey, localTargets] = await Promise.all([
      this.workspaces.readLocalMetadata(),
      this.workspaces.discoverLocalTargets(),
    ])
    const effectiveWorkspaceFilter =
      input.workspaceFilter ?? (process.env.DIFFLAB_WORKSPACE_KEY?.trim() || null)
    let scopedJobSync = false
    let remoteWorkspacesByKey: Map<string, RemoteWorkspaceRecord>
    try {
      remoteWorkspacesByKey = await this.workspaces.listRemoteWorkspaces()
    } catch (error) {
      if (effectiveWorkspaceFilter && error instanceof DifflabApiError && error.status === 403) {
        scopedJobSync = true
        remoteWorkspacesByKey = new Map()
      } else {
        throw error
      }
    }

    const targets = this.workspaces.mergeSyncTargets(localTargets, remoteWorkspacesByKey, {
      workspaceFilter: scopedJobSync ? effectiveWorkspaceFilter : input.workspaceFilter,
      repoFilter: input.repoFilter,
    })

    if (targets.length === 0) {
      return { empty: true, dryRun }
    }

    const { workspacesCreated, workspacesToCreate } = scopedJobSync
      ? { workspacesCreated: [] as string[], workspacesToCreate: [] as string[] }
      : await this.workspaces.ensureRemoteWorkspacesAndRepos(
          targets,
          remoteWorkspacesByKey,
          localMetaByKey,
          dryRun,
        )

    if (dryRun) {
      return await this.planDryRun(targets, remoteWorkspacesByKey, workspacesToCreate, input.prefer)
    }

    const targetSummaries: TargetSyncSummary[] = []
    const conflictEntries: SyncConflictEntry[] = []
    for (const target of targets) {
      const result = await this.syncSingleTarget(target, input.prefer)
      targetSummaries.push(result.summary)
      conflictEntries.push(...result.conflicts)
    }
    this.logger.info(`Synced ${targets.length} target(s)`)

    return {
      empty: false,
      dryRun: false,
      uploaded: targetSummaries.reduce((acc, item) => acc + item.uploaded, 0),
      downloaded: targetSummaries.reduce((acc, item) => acc + item.downloaded, 0),
      skipped: targetSummaries.reduce((acc, item) => acc + item.skipped, 0),
      conflicts: conflictEntries.length,
      unchanged: targetSummaries.reduce((acc, item) => acc + item.unchanged, 0),
      workspacesCreated,
      targets: targetSummaries,
      conflictEntries,
    }
  }

  private async planDryRun(
    targets: ReadonlyArray<SyncTarget>,
    remoteWorkspacesByKey: ReadonlyMap<string, RemoteWorkspaceRecord>,
    workspacesToCreate: string[],
    prefer?: 'local' | 'remote',
  ): Promise<Extract<SyncAllResult, { empty: false; dryRun: true }>> {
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
      const plan = await this.requestSyncPlan(target, scanned, baseManifest, prefer)
      targetSummaries.push({
        workspaceKey: target.workspaceKey,
        repoSlug: target.repoSlug,
        uploads: plan.uploads.length,
        downloads: plan.downloads.length,
        conflicts: plan.conflicts.length,
        unchanged: plan.unchanged.length,
      })
    }

    return {
      empty: false,
      dryRun: true,
      uploads: targetSummaries.reduce((acc, item) => acc + item.uploads, 0),
      downloads: targetSummaries.reduce((acc, item) => acc + item.downloads, 0),
      conflicts: targetSummaries.reduce((acc, item) => acc + item.conflicts, 0),
      unchanged: targetSummaries.reduce((acc, item) => acc + item.unchanged, 0),
      workspacesToCreate,
      targets: targetSummaries,
    }
  }

  private async syncSingleTarget(
    target: SyncTarget,
    prefer?: 'local' | 'remote',
  ): Promise<{ summary: TargetSyncSummary; conflicts: SyncConflictEntry[] }> {
    const { workspaceKey, repoSlug, storeRoot } = target
    const scanned = target.hasLocalDir ? await scanLocalStore(storeRoot) : []
    const baseManifest = target.hasLocalDir ? await readSyncManifest(storeRoot) : {}
    const plan = await this.requestSyncPlan(target, scanned, baseManifest, prefer)

    if (plan.conflicts.length > 0) {
      return {
        summary: {
          workspaceKey,
          repoSlug,
          uploaded: 0,
          downloaded: 0,
          skipped: 0,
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

    const uploadedArtifactKeys = await this.uploadPlannedFiles(plan.uploads, scanned)
    const { nextManifest, downloaded, skipped } = await this.downloadPlannedFiles(
      target,
      plan.downloads,
      scanned,
      baseManifest,
    )

    const { runs: unsyncedFlowRuns, modelUsageByRunId } = await this.readUnsyncedFlowRuns(
      workspaceKey,
      repoSlug,
    )
    if (uploadedArtifactKeys.size > 0 || unsyncedFlowRuns.length > 0) {
      const acceptedFlowRunIds = await this.commitUploadedArtifacts(
        workspaceKey,
        repoSlug,
        uploadedArtifactKeys,
        scanned,
        unsyncedFlowRuns,
        modelUsageByRunId,
      )
      if (acceptedFlowRunIds.length > 0) {
        await this.markLocalFlowRunsSynced(acceptedFlowRunIds)
      }
    }

    if (target.hasLocalDir || downloaded > 0 || Object.keys(nextManifest).length > 0) {
      await writeSyncManifest(storeRoot, nextManifest)
    }

    return {
      summary: {
        workspaceKey,
        repoSlug,
        uploaded: plan.uploads.length,
        downloaded,
        skipped,
        conflicts: 0,
        unchanged: plan.unchanged.length,
      },
      conflicts: [],
    }
  }

  private async requestSyncPlan(
    target: SyncTarget,
    scanned: ReadonlyArray<ScannedFile>,
    baseManifest: Record<string, string>,
    prefer?: 'local' | 'remote',
  ) {
    return this.client.unwrap(
      await this.client.raw.POST('/api/workspaces/{key}/sync/plan', {
        params: { path: { key: target.workspaceKey } },
        body: {
          repoSlug: target.repoSlug,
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
  }

  private async uploadPlannedFiles(
    uploads: ReadonlyArray<{
      kind: ScannedFile['kind']
      slug: string
      relativePath: string
      url: string
      headers: Record<string, string>
    }>,
    scanned: ReadonlyArray<ScannedFile>,
  ): Promise<Set<string>> {
    const scannedById = new Map(scanned.map((f) => [`${f.kind}/${f.slug}/${f.relativePath}`, f]))
    const uploadedArtifactKeys = new Set<string>()
    for (const upload of uploads) {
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
    return uploadedArtifactKeys
  }

  private async downloadPlannedFiles(
    target: SyncTarget,
    downloads: ReadonlyArray<{
      kind: ScannedFile['kind']
      slug: string
      relativePath: string
      url: string
      headers: Record<string, string>
    }>,
    scanned: ReadonlyArray<ScannedFile>,
    baseManifest: Record<string, string>,
  ): Promise<{ nextManifest: Record<string, string>; downloaded: number; skipped: number }> {
    const nextManifest: Record<string, string> = { ...baseManifest }
    const scannedIds = new Set<string>()
    for (const file of scanned) {
      const id = `${file.kind}/${file.slug}/${file.relativePath}`
      scannedIds.add(id)
      nextManifest[id] = file.sha256
    }

    let downloaded = 0
    let skipped = 0
    for (const download of downloads) {
      const id = `${download.kind}/${download.slug}/${download.relativePath}`
      const getRes = await fetch(download.url, { headers: download.headers })
      if (getRes.status === 404) {
        skipped += 1
        if (scannedIds.has(id) && Object.hasOwn(baseManifest, id)) {
          nextManifest[id] = baseManifest[id]!
        } else {
          delete nextManifest[id]
        }
        this.logger
          .withMetadata({
            workspace_key: target.workspaceKey,
            repo_slug: target.repoSlug,
            artifact_file: id,
            status: 404,
          })
          .warn(
            `Skipping missing remote artifact ${target.workspaceKey}/${target.repoSlug} ${id}: HTTP 404`,
          )
        continue
      }
      if (!getRes.ok) {
        throw new DifflabError(`Failed to download ${id}: HTTP ${getRes.status}`)
      }
      const bytes = Buffer.from(await getRes.arrayBuffer())
      const kindDir = KIND_DIRS.find((k) => k.kind === download.kind)!.dir
      const targetPath = join(target.storeRoot, kindDir, download.slug, download.relativePath)
      await writeFileAtomic(targetPath, bytes)
      nextManifest[id] = createHash('sha256').update(bytes).digest('hex')
      downloaded += 1
    }
    return { nextManifest, downloaded, skipped }
  }

  private async commitUploadedArtifacts(
    workspaceKey: string,
    repoSlug: string,
    uploadedArtifactKeys: ReadonlySet<string>,
    scanned: ReadonlyArray<ScannedFile>,
    unsyncedFlowRuns: ReadonlyArray<FlowRun>,
    modelUsageByRunId: ReadonlyMap<
      string,
      Array<{
        harness?: string | null
        model: string
        tokensInput: number
        tokensOutput: number
        tokensCached: number
        costUsdMicros: number
        calls: number
      }>
    >,
  ): Promise<string[]> {
    const artifactsToCommit = []
    for (const pair of uploadedArtifactKeys) {
      const [kind, slug] = pair.split(':') as [ScannedFile['kind'], string]
      const files = scanned.filter((f) => f.kind === kind && f.slug === slug)
      const primaryDoc = KIND_DIRS.find((k) => k.kind === kind)!.primaryDoc
      const primaryFile = files.find((f) => f.relativePath === primaryDoc)
      const primaryText = primaryFile ? primaryFile.bytes.toString('utf8') : ''
      const meta = parseArtifactMarkdownMeta(primaryText, slug)

      artifactsToCommit.push({
        kind,
        slug,
        title: meta.title,
        status: meta.status,
        files: files.map((f) => ({
          relativePath: f.relativePath,
          sha256: f.sha256,
          sizeBytes: f.sizeBytes,
        })),
      })
    }

    const flowRuns =
      unsyncedFlowRuns.length > 0
        ? unsyncedFlowRuns.map((run) => ({
            id: run.id,
            executorType: run.executorType,
            ...(run.executorId && !(run.executorType === 'human' && run.executorId === 'local')
              ? { executorId: run.executorId }
              : {}),
            ownerType: run.ownerType,
            ...(run.ownerUserId !== 'local' ? { ownerUserId: run.ownerUserId } : {}),
            ...(run.ownerTeamId !== 'team' ? { ownerTeamId: run.ownerTeamId } : {}),
            ...(run.attributedUserId !== 'local' ? { attributedUserId: run.attributedUserId } : {}),
            externalAuthorRef: run.externalAuthorRef,
            humanContribution: run.humanContribution,
            attributionJson: AttributionModel.parseJson(run.attributionJson) as Record<
              string,
              unknown
            > | null,
            parentFlowRunId: run.parentFlowRunId,
            flowName: run.flowName,
            flowRev: run.flowRev,
            status: run.status,
            branchName: run.branchName,
            externalPrRef: run.externalPrRef,
            externalIssueRef: run.externalIssueRef,
            durationMs: run.durationMs,
            tokensInput: run.tokensInput,
            tokensOutput: run.tokensOutput,
            tokensCached: run.tokensCached,
            costUsdMicros: run.costUsdMicros,
            modelUsage: modelUsageByRunId.get(run.id),
            metricsJson: FlowRunModel.parseMetricsJson(run.metricsJson),
            startedAt: run.startedAt,
            endedAt: run.endedAt,
          }))
        : undefined

    const committed = this.client.unwrap(
      await this.client.raw.POST('/api/workspaces/{key}/sync/commit', {
        params: { path: { key: workspaceKey } },
        body: { repoSlug, artifacts: artifactsToCommit, ...(flowRuns ? { flowRuns } : {}) },
      }),
    )
    return committed.acceptedFlowRunIds ?? []
  }

  private async readUnsyncedFlowRuns(
    workspaceKey: string,
    repoSlug: string,
  ): Promise<{
    runs: FlowRun[]
    modelUsageByRunId: Map<
      string,
      Array<{
        harness?: string | null
        model: string
        tokensInput: number
        tokensOutput: number
        tokensCached: number
        costUsdMicros: number
        calls: number
      }>
    >
  }> {
    const empty = { runs: [], modelUsageByRunId: new Map() }
    const paths = resolveDifflabPaths()
    const dbFile = await lstatOrNull(paths.database)
    if (!dbFile) return empty
    const db = await DifflabDb.open({ mode: 'local', stateDir: paths.root })
    try {
      await backfillLocalFlowRuns(db, paths.workspaces)
      const runs = (await db.sqliteMetrics?.listUnsyncedFlowRuns({ workspaceKey, repoSlug })) ?? []
      const usageRows = (await db.sqliteMetrics?.listModelUsageForRuns(runs.map((r) => r.id))) ?? []
      const modelUsageByRunId = new Map<
        string,
        Array<{
          harness?: string | null
          model: string
          tokensInput: number
          tokensOutput: number
          tokensCached: number
          costUsdMicros: number
          calls: number
        }>
      >()
      for (const row of usageRows) {
        const list = modelUsageByRunId.get(row.flowRunId) ?? []
        list.push({
          harness: row.harness,
          model: row.model,
          tokensInput: row.tokensInput,
          tokensOutput: row.tokensOutput,
          tokensCached: row.tokensCached,
          costUsdMicros: row.costUsdMicros,
          calls: row.calls,
        })
        modelUsageByRunId.set(row.flowRunId, list)
      }
      return { runs, modelUsageByRunId }
    } finally {
      await db.close()
    }
  }

  private async markLocalFlowRunsSynced(ids: readonly string[]): Promise<void> {
    const paths = resolveDifflabPaths()
    const dbFile = await lstatOrNull(paths.database)
    if (!dbFile) return
    const db = await DifflabDb.open({ mode: 'local', stateDir: paths.root })
    try {
      await db.sqliteMetrics?.markFlowRunsSynced(ids)
    } finally {
      await db.close()
    }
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
      if (
        !slugEntry.isDirectory() ||
        slugEntry.isSymbolicLink() ||
        !SAFE_SEGMENT_REGEX.test(slugEntry.name)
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
    if (!SAFE_SEGMENT_REGEX.test(entry.name)) continue
    if (entry.isDirectory() && IGNORED_ARTIFACT_DIRS.has(entry.name)) continue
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
