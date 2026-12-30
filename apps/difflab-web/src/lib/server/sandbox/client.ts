import type { ExecutionEnvironment, SandboxRuntimeKind } from 'difflab-db'
import {
  createSandboxClients,
  fromProtoEnvironment,
  fromProtoJobStatus,
  fromProtoRunnerStatus,
  fromProtoRuntimeKind,
  fromProtoSandboxStatus,
  signConnectRunnerToken,
  signSandboxServiceToken,
  toProtoJobKind,
  toProtoTargetEnvironment,
  type SandboxServiceClients,
} from 'sandbox'
import type { ExecutionJob, RunnerInfo, SandboxInstance } from 'sandbox/gen'
import { getActiveRequestId } from 'utils/logx'

// Constants -------------------------------------------------------------------
const DEFAULT_SANDBOX_API_URL = 'http://127.0.0.1:8080'
const DEFAULT_SERVICE_JWT_SECRET = 'difflab-dev-sandbox-service-jwt-secret'

// Types -----------------------------------------------------------------------
/** Selected sandbox orchestration backend (`connectrpc` or `legacy`). */
export type SandboxBackendMode = 'connectrpc' | 'legacy'

/** Normalized job returned by `SandboxApiBackendClient`. */
export type ConnectExecutionJobView = {
  readonly id: string
  readonly organizationId: string
  readonly workspaceId: string | null
  readonly workspaceKey: string
  readonly flowRunId: string
  readonly parentFlowRunId: string | null
  readonly targetUserId: string | null
  readonly requestedByUserId: string | null
  readonly idempotencyKey: string
  readonly dedupeKey: string | null
  readonly flowName: string
  readonly prompt: string | null
  readonly command: string | null
  readonly repoUrl: string | null
  readonly repoSlug: string | null
  readonly branchName: string | null
  readonly sourceKind: string
  readonly externalRef: string | null
  readonly assignedEnvironment: ExecutionEnvironment | null
  readonly runtimeKind: SandboxRuntimeKind | null
  readonly runnerId: string | null
  readonly sandboxId: string | null
  readonly status:
    'queued' | 'leased' | 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted'
  readonly currentPhase: string | null
  readonly exitCode: number | null
  readonly errorMessage: string | null
  readonly logTail: string | null
  readonly createdAt: string
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly updatedAt: string
}

/** Normalized runner returned by `SandboxApiBackendClient.listRunners`. */
export type ConnectRunnerView = {
  readonly id: string
  readonly organizationId: string
  readonly userId: string | null
  readonly sandboxId: string | null
  readonly runnerKey: string
  readonly displayName: string
  readonly environment: ExecutionEnvironment
  readonly runtimeKind: SandboxRuntimeKind
  readonly muxBackend: string
  readonly maxConcurrency: number
  readonly activeJobs: number
  readonly status: 'online' | 'draining' | 'offline' | 'revoked'
  readonly lastHeartbeatAt: string
  readonly presenceExpiresAt: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** Normalized sandbox returned by `SandboxApiBackendClient.listSandboxes`. */
export type ConnectSandboxView = {
  readonly id: string
  readonly organizationId: string
  readonly workspaceId: string | null
  readonly environment: ExecutionEnvironment
  readonly runtimeKind: SandboxRuntimeKind
  readonly externalRef: string
  readonly runtimeClass: string
  readonly status: 'provisioning' | 'ready' | 'hibernated' | 'terminated'
  readonly image: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastActiveAt: string | null
}

/** Injectable configuration for `SandboxApiBackendClient`. */
export type SandboxApiBackendClientOptions = {
  readonly baseUrl?: string
  readonly serviceJwtSecret?: string
  readonly env?: NodeJS.ProcessEnv
  readonly httpVersion?: '1.1' | '2'
}

// API -------------------------------------------------------------------------
/** Resolve `DIFFLAB_SANDBOX_BACKEND` (`connectrpc` or `legacy`, defaulting to `legacy` until Wave 4 cutover). */
export function resolveSandboxBackendMode(
  env: NodeJS.ProcessEnv = process.env,
): SandboxBackendMode {
  return env.DIFFLAB_SANDBOX_BACKEND?.trim().toLowerCase() === 'connectrpc'
    ? 'connectrpc'
    : 'legacy'
}

/** ConnectRPC client wrapper used by `apps/difflab-web` to communicate with `apps/difflab-sandbox-api`. */
export class SandboxApiBackendClient {
  private readonly baseUrl: string
  private readonly serviceJwtSecret: string
  private readonly httpVersion: '1.1' | '2'

  constructor(options: SandboxApiBackendClientOptions = {}) {
    const env = options.env ?? process.env
    this.baseUrl = (options.baseUrl ?? env.SANDBOX_API_URL ?? DEFAULT_SANDBOX_API_URL).replace(
      /\/+$/,
      '',
    )
    this.serviceJwtSecret =
      options.serviceJwtSecret ??
      env.SANDBOX_SERVICE_JWT_SECRET?.trim() ??
      DEFAULT_SERVICE_JWT_SECRET
    this.httpVersion = options.httpVersion ?? '1.1'
  }

  /** Enqueue a job on `difflab-sandbox-api` over ConnectRPC `ExecutionService.DispatchJob`. */
  async dispatchJob(input: {
    readonly organizationId: string
    readonly workspaceId?: string | null
    readonly workspaceKey: string
    readonly flowRunId?: string
    readonly parentFlowRunId?: string | null
    readonly targetUserId?: string | null
    readonly requestedByUserId?: string | null
    readonly idempotencyKey: string
    readonly dedupeKey?: string | null
    readonly jobKind?: 'sandbox_flow' | 'ci_job'
    readonly flowName: string
    readonly prompt?: string | null
    readonly command?: string | null
    readonly repoUrl?: string | null
    readonly repoSlug?: string | null
    readonly branchName?: string | null
    readonly sourceKind?: string
    readonly externalRef?: string | null
    readonly targetEnvironment?: 'auto' | 'local' | 'remote'
    readonly syncToken?: string | null
    readonly callbackUrl?: string | null
    readonly metadataJson?: string | null
    readonly requestId?: string | null
  }): Promise<{
    readonly job: ConnectExecutionJobView
    readonly deduplicated: boolean
    readonly dedupeReason: string | null
  }> {
    const clients = this.createClientsForOrg(input.organizationId, input.requestId ?? undefined)
    const res = await clients.execution.dispatchJob({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId ?? '',
      workspaceKey: input.workspaceKey,
      flowRunId: input.flowRunId ?? '',
      parentFlowRunId: input.parentFlowRunId ?? '',
      targetUserId: input.targetUserId ?? '',
      requestedByUserId: input.requestedByUserId ?? '',
      idempotencyKey: input.idempotencyKey,
      dedupeKey: input.dedupeKey ?? '',
      jobKind: toProtoJobKind(input.jobKind ?? 'sandbox_flow'),
      flowName: input.flowName,
      prompt: input.prompt ?? '',
      command: input.command ?? '',
      repoUrl: input.repoUrl ?? '',
      repoSlug: input.repoSlug ?? '',
      branchName: input.branchName ?? '',
      sourceKind: input.sourceKind ?? 'web',
      externalRef: input.externalRef ?? '',
      targetEnvironment: toProtoTargetEnvironment(input.targetEnvironment ?? 'auto'),
      syncToken: input.syncToken ?? '',
      callbackUrl: input.callbackUrl ?? '',
      metadataJson: input.metadataJson ?? '',
    })
    if (!res.job) {
      throw new Error('difflab-sandbox-api DispatchJob returned no job')
    }
    return {
      job: mapProtoJob(res.job),
      deduplicated: res.deduplicated,
      dedupeReason: res.dedupeReason || null,
    }
  }

  /** Fetch an execution job by ID from `difflab-sandbox-api`. */
  async getJob(organizationId: string, jobId: string): Promise<ConnectExecutionJobView> {
    const clients = this.createClientsForOrg(organizationId)
    const res = await clients.execution.getJob({ organizationId, jobId })
    if (!res.job) {
      throw new Error(`Execution job not found: ${jobId}`)
    }
    return mapProtoJob(res.job)
  }

  /** Cancel an execution job via `ExecutionService.CancelJob`. */
  async cancelJob(
    organizationId: string,
    jobId: string,
    reason?: string,
  ): Promise<{ readonly job: ConnectExecutionJobView; readonly canceled: boolean }> {
    const clients = this.createClientsForOrg(organizationId)
    const res = await clients.execution.cancelJob({
      organizationId,
      jobId,
      reason: reason ?? '',
    })
    if (!res.job) {
      throw new Error(`Execution job not found: ${jobId}`)
    }
    return { job: mapProtoJob(res.job), canceled: res.canceled }
  }

  /** List runners registered under `organizationId` from `difflab-sandbox-api`. */
  async listRunners(
    organizationId: string,
    options: { readonly includeOffline?: boolean } = {},
  ): Promise<ConnectRunnerView[]> {
    const clients = this.createClientsForOrg(organizationId)
    const res = await clients.runner.listRunners({
      organizationId,
      includeOffline: options.includeOffline ?? true,
    })
    return res.runners.map(mapProtoRunner)
  }

  /** Revoke a runner registration via `RunnerService.RevokeRunner`. */
  async revokeRunner(organizationId: string, runnerId: string): Promise<boolean> {
    const clients = this.createClientsForOrg(organizationId)
    const res = await clients.runner.revokeRunner({ organizationId, runnerId })
    return res.revoked
  }

  /** List sandboxes managed by `difflab-sandbox-api`. */
  async listSandboxes(
    organizationId: string,
    options: { readonly workspaceId?: string; readonly includeTerminated?: boolean } = {},
  ): Promise<ConnectSandboxView[]> {
    const clients = this.createClientsForOrg(organizationId)
    const res = await clients.sandbox.listSandboxes({
      organizationId,
      workspaceId: options.workspaceId ?? '',
      includeTerminated: options.includeTerminated ?? false,
    })
    return res.sandboxes.map(mapProtoSandbox)
  }

  /** Release or hibernate a managed remote sandbox. */
  async releaseSandbox(
    organizationId: string,
    sandboxId: string,
    hibernate = false,
  ): Promise<boolean> {
    const clients = this.createClientsForOrg(organizationId)
    const res = await clients.sandbox.releaseSandbox({
      organizationId,
      sandboxId,
      hibernate,
    })
    return res.released
  }

  /** Mint a ConnectRPC `sandbox_runner` JWT scoped to `difflab-sandbox-api`. */
  async mintConnectRunnerToken(input: {
    readonly organizationId: string
    readonly environment: 'local' | 'remote'
    readonly userId?: string | null
    readonly sandboxId?: string | null
    readonly ttlSeconds?: number
  }): Promise<{ readonly token: string; readonly expiresAt: string }> {
    const ttlSeconds = input.ttlSeconds ?? 60 * 60 * 24
    const token = await signConnectRunnerToken({ ...input, ttlSeconds }, this.serviceJwtSecret)
    return {
      token,
      expiresAt: new Date(Date.now() + ttlSeconds * 1_000).toISOString(),
    }
  }

  // Helpers -------------------------------------------------------------------
  private createClientsForOrg(
    organizationId: string,
    explicitRequestId?: string,
  ): SandboxServiceClients {
    return createSandboxClients({
      baseUrl: this.baseUrl,
      httpVersion: this.httpVersion,
      getToken: () => signSandboxServiceToken({ organizationId }, this.serviceJwtSecret),
      getRequestId: () => explicitRequestId ?? getActiveRequestId(),
    })
  }
}

// Helpers ---------------------------------------------------------------------
function mapProtoJob(job: ExecutionJob): ConnectExecutionJobView {
  return {
    id: job.id,
    organizationId: job.organizationId,
    workspaceId: job.workspaceId || null,
    workspaceKey: job.workspaceKey,
    flowRunId: job.flowRunId,
    parentFlowRunId: job.parentFlowRunId || null,
    targetUserId: job.targetUserId || null,
    requestedByUserId: job.requestedByUserId || null,
    idempotencyKey: job.idempotencyKey,
    dedupeKey: job.dedupeKey || null,
    flowName: job.flowName,
    prompt: job.prompt || null,
    command: job.command || null,
    repoUrl: job.repoUrl || null,
    repoSlug: job.repoSlug || null,
    branchName: job.branchName || null,
    sourceKind: job.sourceKind || 'web',
    externalRef: job.externalRef || null,
    assignedEnvironment: fromProtoEnvironment(job.assignedEnvironment),
    runtimeKind: fromProtoRuntimeKind(job.runtimeKind),
    runnerId: job.runnerId || null,
    sandboxId: job.sandboxId || null,
    status: fromProtoJobStatus(job.status),
    currentPhase: job.currentPhase || null,
    exitCode: job.hasExitCode ? job.exitCode : null,
    errorMessage: job.errorMessage || null,
    logTail: job.logTail || null,
    createdAt: job.createdAt,
    startedAt: job.startedAt || null,
    completedAt: job.completedAt || null,
    updatedAt: job.updatedAt,
  }
}

function mapProtoRunner(runner: RunnerInfo): ConnectRunnerView {
  return {
    id: runner.id,
    organizationId: runner.organizationId,
    userId: runner.userId || null,
    sandboxId: runner.sandboxId || null,
    runnerKey: runner.runnerKey,
    displayName: runner.displayName,
    environment: fromProtoEnvironment(runner.environment) ?? 'remote',
    runtimeKind: fromProtoRuntimeKind(runner.runtimeKind) ?? 'docker',
    muxBackend: runner.muxBackend || 'none',
    maxConcurrency: runner.maxConcurrency,
    activeJobs: runner.activeJobs,
    status: fromProtoRunnerStatus(runner.status),
    lastHeartbeatAt: runner.lastHeartbeatAt,
    presenceExpiresAt: runner.presenceExpiresAt,
    createdAt: runner.createdAt,
    updatedAt: runner.updatedAt,
  }
}

function mapProtoSandbox(sb: SandboxInstance): ConnectSandboxView {
  return {
    id: sb.id,
    organizationId: sb.organizationId,
    workspaceId: sb.workspaceId || null,
    environment: fromProtoEnvironment(sb.environment) ?? 'remote',
    runtimeKind: fromProtoRuntimeKind(sb.runtimeKind) ?? 'docker',
    externalRef: sb.externalRef,
    runtimeClass: sb.runtimeClass || 'default',
    status: fromProtoSandboxStatus(sb.status),
    image: sb.image || null,
    createdAt: sb.createdAt,
    updatedAt: sb.updatedAt,
    lastActiveAt: sb.lastActiveAt || null,
  }
}
