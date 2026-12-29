import { randomUUID } from 'node:crypto'
import {
  OrganizationNotFoundError,
  WorkspaceNotFoundError,
  WorkspaceValidationError,
  type DifflabDb,
  type DispatchAssignedTarget,
  type DispatchExecutionTarget,
  type DispatchSourceKind,
  type ExecutorType,
  type FlowDispatchJob,
  type MuxBackend,
  type SandboxLocalInterruptionPolicy,
  type SandboxPolicy,
  type SandboxRunner,
  type WorkstationConfig,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { serializeMiseTools, validateMiseToolsToml } from 'utils/misex'
import {
  resolveRunnerJwtSecret,
  signJobSyncToken,
  type AuthenticatedSession,
} from '../auth/index.js'
import { getWebRuntime } from '../runtime.js'
import {
  SandboxApiBackendClient,
  type ConnectExecutionJobView,
  type ConnectRunnerView,
} from '../sandbox/index.js'

// Constants -------------------------------------------------------------------
const DEFAULT_FLOWS_SESSION = 'difflab-flows'

// Types -----------------------------------------------------------------------
/** Error thrown when a caller is not authorized to access an organization's sandbox resources. */
export class SandboxForbiddenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SandboxForbiddenError'
  }
}

/** Error thrown when `apps/difflab-sandbox-api` is unreachable or returns an unavailable status. */
export class SandboxBackendUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxBackendUnavailableError'
  }
}

/** Routing explanation returned alongside a newly enqueued flow dispatch job. */
export type DispatchRoutingDecision = {
  readonly target: DispatchAssignedTarget
  readonly reason:
    | 'local_online'
    | 'local_offline'
    | 'local_at_capacity'
    | 'forced_local'
    | 'forced_remote'
    | 'queued_waiting_for_local_runner'
  readonly runnerId?: string
  readonly sandboxId?: string
}

/** Input payload for `POST /api/sandboxes/dispatch`. */
export type DispatchFlowInput = {
  readonly orgSlug?: string
  readonly workspaceKey: string
  readonly flowName: string
  readonly prompt?: string | null
  readonly command?: string | null
  readonly repoUrl?: string | null
  readonly repoSlug?: string | null
  readonly branchName?: string | null
  readonly targetUserId?: string | null
  readonly sourceKind?: DispatchSourceKind
  readonly externalRef?: string | null
  readonly parentFlowRunId?: string | null
  readonly executorType?: ExecutorType
  readonly executorId?: string | null
  readonly attributedUserId?: string | null
  readonly externalAuthorRef?: string | null
  readonly executionTarget?: DispatchExecutionTarget
  readonly muxBackend?: MuxBackend | null
  readonly idempotencyKey?: string | null
  readonly dedupeKey?: string | null
  readonly requestId?: string | null
  readonly jobKind?: 'sandbox_flow' | 'ci_job'
}

/** Result returned by `SandboxRunnerService.dispatch`. */
export type DispatchFlowResult = {
  readonly job: FlowDispatchJob
  readonly routing: DispatchRoutingDecision
}

/** Machine card data pairing a developer machine or remote sandbox with its nested running flows. */
export type ActiveMachineOverview = {
  readonly kind: 'workstation' | 'sandbox'
  readonly id: string
  readonly displayName: string
  readonly ownerLabel: string | null
  readonly status: string
  readonly runnerId: string | null
  readonly sandboxId: string | null
  readonly environment?: 'local' | 'remote' | null
  readonly runtimeKind?: 'host' | 'docker' | 'k8s-job' | 'agent-sandbox' | null
  readonly providerKind: string | null
  readonly muxBackend: MuxBackend | null
  readonly muxSession: string | null
  readonly defaultHarness: string | null
  readonly activeJobs: number
  readonly maxConcurrency: number
  readonly lastHeartbeatAt: string | null
  readonly runningFlows: FlowDispatchJob[]
}

/** Overview payload returned by `GET /api/sandboxes/overview`. */
export type SandboxesOverview = {
  readonly organizationId: string
  readonly organizationSlug: string
  readonly connectedWorkstations: ActiveMachineOverview[]
  readonly activeSandboxes: ActiveMachineOverview[]
  readonly unassignedJobs: FlowDispatchJob[]
  readonly activeJobs: FlowDispatchJob[]
  readonly policy: SandboxPolicy
  readonly workstation: WorkstationConfig | null
}

/** Input for updating org-level sandbox configuration and runner policies. */
export type UpdateSandboxPolicyInput = {
  readonly miseToml: string
  readonly fnoxToml?: string | null
  readonly harnessConfigJson?: string | null
  readonly presenceLeaseMs?: number
  readonly localJobLeaseMs?: number
  readonly remoteJobLeaseMs?: number
  readonly localInterruptionPolicy?: SandboxLocalInterruptionPolicy
}

/** Injectable dependencies for `SandboxRunnerService`. */
export type SandboxRunnerServiceOptions = {
  readonly db?: DifflabDb
  readonly jwtSecret?: string
  readonly apiUrl?: string
  readonly connectClient?: SandboxApiBackendClient
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Control-plane service delegating all sandbox/runner orchestration strictly to `apps/difflab-sandbox-api` over ConnectRPC. */
export class SandboxRunnerService {
  private readonly injectedDb?: DifflabDb
  private readonly injectedJwtSecret?: string
  private readonly apiUrl?: string
  private readonly injectedConnectClient?: SandboxApiBackendClient
  private readonly env: NodeJS.ProcessEnv
  private readonly logger: ILogLayer

  constructor(options: SandboxRunnerServiceOptions = {}) {
    this.injectedDb = options.db
    this.injectedJwtSecret = options.jwtSecret
    this.apiUrl = options.apiUrl
    this.injectedConnectClient = options.connectClient
    this.env = options.env ?? process.env
    this.logger =
      options.logger ?? createAppLogger(['difflab', 'web', 'api', 'sandboxes', 'runners'])
  }

  /** Enqueue a flow job via `apps/difflab-sandbox-api` ConnectRPC `ExecutionService.DispatchJob`. */
  async dispatch(
    session: AuthenticatedSession,
    input: DispatchFlowInput,
  ): Promise<DispatchFlowResult> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, input.orgSlug)
    return await this.dispatchViaConnectRpc(db, org, session, input)
  }

  /** Inspect a single dispatch job by ID via `ExecutionService.GetJob`. */
  async getJob(
    session: AuthenticatedSession,
    jobId: string,
    orgSlug?: string,
  ): Promise<FlowDispatchJob> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug)
    try {
      const rpcJob = await this.getConnectClient().getJob(org.id, jobId)
      return mapConnectJobToDispatchJob(rpcJob)
    } catch (error) {
      if (isConnectNotFound(error)) {
        throw new WorkspaceNotFoundError(`Dispatch job not found: ${jobId}`)
      }
      throw error
    }
  }

  /** Cancel an in-flight or queued execution job via `ExecutionService.CancelJob`. */
  async cancelJob(
    session: AuthenticatedSession,
    jobId: string,
    reason?: string,
    orgSlug?: string,
  ): Promise<{ readonly job: FlowDispatchJob; readonly canceled: boolean }> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug)
    try {
      const res = await this.getConnectClient().cancelJob(org.id, jobId, reason)
      return { job: mapConnectJobToDispatchJob(res.job), canceled: res.canceled }
    } catch (error) {
      if (isConnectNotFound(error)) {
        throw new WorkspaceNotFoundError(`Dispatch job not found: ${jobId}`)
      }
      throw error
    }
  }

  /** Requeue an interrupted or failed dispatch job via ConnectRPC `ExecutionService.DispatchJob`. */
  async retryJob(
    session: AuthenticatedSession,
    jobId: string,
    options: { assignedTarget?: DispatchAssignedTarget; orgSlug?: string } = {},
  ): Promise<FlowDispatchJob> {
    const existing = await this.getJob(session, jobId, options.orgSlug)
    if (existing.status !== 'interrupted' && existing.status !== 'failed') {
      throw new WorkspaceValidationError(
        `Only interrupted or failed jobs can be retried (current status: ${existing.status})`,
      )
    }
    const dispatched = await this.dispatch(session, {
      orgSlug: options.orgSlug ?? existing.organizationId,
      workspaceKey: existing.workspaceKey,
      flowName: existing.flowName,
      prompt: existing.prompt,
      command: existing.command,
      repoUrl: existing.repoUrl,
      repoSlug: existing.repoSlug,
      branchName: existing.branchName,
      targetUserId: existing.targetUserId === 'remote' ? null : existing.targetUserId,
      sourceKind: existing.sourceKind,
      externalRef: existing.externalRef,
      parentFlowRunId: existing.parentFlowRunId,
      executionTarget: options.assignedTarget ?? existing.executionTarget,
      idempotencyKey: `retry:${existing.id}:${randomUUID()}`,
    })
    return dispatched.job
  }

  /** Revoke a runner registration via `RunnerService.RevokeRunner`. */
  async deleteRunner(
    session: AuthenticatedSession,
    runnerId: string,
    orgSlug?: string,
  ): Promise<{ deleted: true; runnerId: string }> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug)
    const revoked = await this.getConnectClient().revokeRunner(org.id, runnerId)
    if (!revoked) {
      throw new WorkspaceNotFoundError(`Sandbox runner not found: ${runnerId}`)
    }
    return { deleted: true, runnerId }
  }

  /** Mint a ConnectRPC `sandbox_runner` JWT scoped to `apps/difflab-sandbox-api`. */
  async mintRunnerToken(
    session: AuthenticatedSession,
    input: {
      readonly orgSlug?: string
      readonly sandboxId: string
      readonly environment?: 'local' | 'remote'
      readonly ttlSeconds?: number
    },
  ): Promise<{ token: string; expiresAt: string; sandboxId: string }> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, input.orgSlug, {
      requireAdmin: true,
    })
    const environment = input.environment ?? (input.sandboxId === 'local' ? 'local' : 'remote')
    const signed = await this.getConnectClient().mintConnectRunnerToken({
      organizationId: org.id,
      environment,
      userId: environment === 'local' ? session.userId : null,
      sandboxId: input.sandboxId,
      ttlSeconds: input.ttlSeconds,
    })
    return {
      token: signed.token,
      expiresAt: signed.expiresAt,
      sandboxId: input.sandboxId,
    }
  }

  /** List runners registered under an organization via `RunnerService.ListRunners`. */
  async listRunners(session: AuthenticatedSession, orgSlug?: string): Promise<SandboxRunner[]> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug)
    const runners = await this.getConnectClient().listRunners(org.id, { includeOffline: true })
    return runners.map(mapConnectRunnerToSandboxRunner)
  }

  /** Release or hibernate a managed remote sandbox via `SandboxService.ReleaseSandbox`. */
  async releaseSandbox(
    session: AuthenticatedSession,
    sandboxId: string,
    options: { readonly orgSlug?: string; readonly hibernate?: boolean } = {},
  ): Promise<{ ok: true }> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, options.orgSlug, {
      requireAdmin: true,
    })
    const released = await this.getConnectClient().releaseSandbox(
      org.id,
      sandboxId,
      options.hibernate ?? false,
    )
    if (!released) {
      throw new WorkspaceNotFoundError(`Sandbox not found: ${sandboxId}`)
    }
    return { ok: true }
  }

  /** Build the machine-grouped org overview powering `/<owner>/sandboxes` (`Active` and `Sandbox Config`). */
  async getOverview(session: AuthenticatedSession, orgSlug?: string): Promise<SandboxesOverview> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug)
    return await this.getConnectRpcOverview(db, org)
  }

  /** Fetch an organization's `mise.toml` workstation tool configuration. */
  async getWorkstationConfig(
    session: AuthenticatedSession,
    orgSlug: string,
  ): Promise<WorkstationConfig | null> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug)
    if (db.dialect !== 'postgres' || org.id === 'local') {
      return null
    }
    return await db.sandboxes.getWorkstationConfig(org.id)
  }

  /** Save an organization's `mise.toml` workstation tool configuration (admin only). */
  async upsertWorkstationConfig(
    session: AuthenticatedSession,
    orgSlug: string,
    input: { miseToml: string; fnoxToml?: string | null },
  ): Promise<WorkstationConfig> {
    const validated = validateMiseToolsToml(input.miseToml)
    if (!validated.valid) {
      throw new WorkspaceValidationError(validated.error)
    }
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug, { requireAdmin: true })
    if (db.dialect !== 'postgres' || org.id === 'local') {
      throw new WorkspaceValidationError(
        'Organization workstation configuration requires PostgreSQL cloud mode',
      )
    }
    return await db.sandboxes.upsertWorkstationConfig({
      organizationId: org.id,
      miseToml: serializeMiseTools(validated.tools),
      fnoxToml: input.fnoxToml ?? null,
      updatedByUserId: session.userId,
    })
  }

  /** Save organization sandbox configuration (`mise.toml`, remote harness defaults, lease/interruption policy). */
  async upsertOrgSandboxPolicy(
    session: AuthenticatedSession,
    orgSlug: string,
    input: UpdateSandboxPolicyInput,
  ): Promise<SandboxPolicy> {
    const validated = validateMiseToolsToml(input.miseToml)
    if (!validated.valid) {
      throw new WorkspaceValidationError(validated.error)
    }
    const serializedMise = serializeMiseTools(validated.tools)
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug, { requireAdmin: true })
    const saved = await db.sandboxRunners.upsertPolicy({
      organizationId: org.id,
      miseToml: serializedMise,
      fnoxToml: input.fnoxToml,
      harnessConfigJson: input.harnessConfigJson,
      presenceLeaseMs: input.presenceLeaseMs,
      localJobLeaseMs: input.localJobLeaseMs,
      remoteJobLeaseMs: input.remoteJobLeaseMs,
      localInterruptionPolicy: input.localInterruptionPolicy,
      updatedByUserId: session.userId,
    })

    if (db.dialect === 'postgres' && org.id !== 'local') {
      await db.sandboxes
        .upsertWorkstationConfig({
          organizationId: org.id,
          miseToml: serializedMise,
          fnoxToml: input.fnoxToml ?? null,
          harnessConfigJson: input.harnessConfigJson ?? null,
          runnerPolicyJson: JSON.stringify({
            presenceLeaseMs: saved.presenceLeaseMs,
            localJobLeaseMs: saved.localJobLeaseMs,
            remoteJobLeaseMs: saved.remoteJobLeaseMs,
            localInterruptionPolicy: saved.localInterruptionPolicy,
          }),
          updatedByUserId: session.userId,
        })
        .catch(() => undefined)
    }
    return saved
  }

  // Helpers -------------------------------------------------------------------
  private async getDb(): Promise<DifflabDb> {
    return this.injectedDb ?? (await getWebRuntime().getDb())
  }

  private resolveJwtSecret(): string {
    return this.injectedJwtSecret ?? resolveRunnerJwtSecret()
  }

  private getConnectClient(): SandboxApiBackendClient {
    return this.injectedConnectClient ?? new SandboxApiBackendClient({ env: this.env })
  }

  private async resolveTargetOrganization(
    db: DifflabDb,
    session: AuthenticatedSession,
    orgSlug?: string,
    options: { requireAdmin?: boolean } = {},
  ): Promise<{ id: string; slug: string }> {
    if (db.dialect === 'sqlite' || session.organizationId === 'local') {
      const localProfile =
        db.dialect === 'sqlite' ? await db.localProfile.getLocalProfile().catch(() => null) : null
      return { id: 'local', slug: localProfile?.handle ?? orgSlug?.trim() ?? 'local' }
    }
    const target = orgSlug?.trim() || session.organizationId
    const org =
      (await db.organizations.getOrganizationBySlug(target)) ??
      (await db.organizations.getOrganizationById(target))
    if (!org) {
      if (session.via === 'loopback') {
        return { id: 'local', slug: target }
      }
      throw new OrganizationNotFoundError(`Organization not found: ${target}`)
    }
    if (session.via === 'bearer') {
      if (session.organizationId !== org.id && session.organizationId !== org.slug) {
        throw new SandboxForbiddenError('Caller token is not authorized for target organization')
      }
      return { id: org.id, slug: org.slug }
    }
    if (!session.userId) {
      throw new SandboxForbiddenError('Authenticated user is required')
    }
    const role = await db.organizations.getMemberRole(org.id, session.userId)
    if (!role) {
      throw new SandboxForbiddenError('Caller is not a member of the target organization')
    }
    if (options.requireAdmin && role !== 'owner' && role !== 'admin') {
      throw new SandboxForbiddenError('Organization owner or admin role is required')
    }
    return { id: org.id, slug: org.slug }
  }

  private async findWorkspace(
    db: DifflabDb,
    organizationId: string,
    workspaceKey: string,
    userId: string | null,
  ) {
    const workspaces = await db.workspaces
      .listWorkspaces({ organizationId, userId: userId ?? null })
      .catch(() => [])
    return (
      workspaces.find((ws) => ws.key.toUpperCase() === workspaceKey.trim().toUpperCase()) ?? null
    )
  }

  private async dispatchViaConnectRpc(
    db: DifflabDb,
    org: { id: string; slug: string },
    session: AuthenticatedSession,
    input: DispatchFlowInput,
  ): Promise<DispatchFlowResult> {
    const workspace = await this.findWorkspace(db, org.id, input.workspaceKey, session.userId)
    const defaultRemote = workspace?.gitRemotes[0] ?? null
    const resolvedRepoUrl = input.repoUrl?.trim() || defaultRemote?.remoteUrl || null
    const resolvedRepoSlug = input.repoSlug?.trim() || defaultRemote?.slug || null
    const targetUserId =
      input.targetUserId !== undefined ? input.targetUserId?.trim() || null : session.userId
    const executionTarget: DispatchExecutionTarget = input.executionTarget ?? 'auto'
    const flowRunId = randomUUID()
    const idempotencyKey = input.idempotencyKey?.trim() || randomUUID()

    const syncToken = (
      await signJobSyncToken(
        {
          organizationId: org.id,
          userId: targetUserId ?? session.userId ?? `bot_${org.id}`,
          workspaceKey: input.workspaceKey.trim().toUpperCase(),
          jobId: flowRunId,
          ttlSeconds: 3_600,
        },
        this.resolveJwtSecret(),
      )
    ).token

    const publicBase = (
      this.apiUrl ??
      this.env.DIFFLAB_PUBLIC_URL ??
      this.env.ORIGIN ??
      `http://127.0.0.1:${this.env.PORT ?? '8787'}`
    ).replace(/\/+$/, '')
    const callbackUrl = `${publicBase}/api/integrations/sandbox/callback`

    const res = await this.getConnectClient().dispatchJob({
      organizationId: org.id,
      workspaceId: workspace?.id ?? null,
      workspaceKey: input.workspaceKey.trim().toUpperCase(),
      flowRunId,
      parentFlowRunId: input.parentFlowRunId ?? null,
      targetUserId,
      requestedByUserId: session.userId ?? null,
      idempotencyKey,
      dedupeKey: input.dedupeKey ?? null,
      jobKind: input.jobKind ?? 'sandbox_flow',
      flowName: input.flowName.trim(),
      prompt: input.prompt ?? null,
      command: input.command ?? null,
      repoUrl: resolvedRepoUrl,
      repoSlug: resolvedRepoSlug,
      branchName: input.branchName?.trim() || null,
      sourceKind: input.sourceKind ?? 'web',
      externalRef: input.externalRef ?? null,
      targetEnvironment: executionTarget,
      syncToken,
      callbackUrl,
      requestId: input.requestId ?? null,
    })

    const mapped = mapConnectJobToDispatchJob(res.job)
    const assignedTarget: DispatchAssignedTarget =
      res.job.assignedEnvironment === 'local' ? 'local' : 'remote'

    this.logger
      .withMetadata({
        job_id: mapped.id,
        organization_id: org.id,
        assigned_target: assignedTarget,
        flow_name: mapped.flowName,
        deduplicated: res.deduplicated,
      })
      .info('Dispatched flow job to difflab-sandbox-api')

    return {
      job: mapped,
      routing: {
        target: assignedTarget,
        reason:
          executionTarget === 'remote'
            ? 'forced_remote'
            : executionTarget === 'local'
              ? 'forced_local'
              : assignedTarget === 'local'
                ? 'local_online'
                : 'local_offline',
        ...(res.job.runnerId ? { runnerId: res.job.runnerId } : {}),
        ...(res.job.sandboxId ? { sandboxId: res.job.sandboxId } : {}),
      },
    }
  }

  private async getConnectRpcOverview(
    db: DifflabDb,
    org: { id: string; slug: string },
  ): Promise<SandboxesOverview> {
    const client = this.getConnectClient()
    const [rpcRunners, rpcSandboxes, activeExecJobs, existingPolicy, workstation] =
      await Promise.all([
        client.listRunners(org.id, { includeOffline: true }).catch(() => []),
        client.listSandboxes(org.id, { includeTerminated: false }).catch(() => []),
        db.dialect === 'postgres'
          ? db.execution.listActiveJobs(org.id, 100).catch(() => [])
          : Promise.resolve([]),
        db.sandboxRunners.getPolicy(org.id),
        db.dialect === 'postgres' && org.id !== 'local'
          ? db.sandboxes.getWorkstationConfig(org.id).catch(() => null)
          : Promise.resolve(null),
      ])

    const policy: SandboxPolicy =
      existingPolicy ??
      (await db.sandboxRunners.upsertPolicy({
        organizationId: org.id,
        miseToml: workstation?.miseToml ?? '',
        fnoxToml: workstation?.fnoxToml ?? null,
        harnessConfigJson: workstation?.harnessConfigJson ?? null,
      }))

    const mappedJobs = activeExecJobs.map((job) =>
      mapConnectJobToDispatchJob({
        ...job,
        assignedEnvironment: job.assignedEnvironment,
        runtimeKind: job.runtimeKind,
      }),
    )
    const jobsByRunnerId = new Map<string, FlowDispatchJob[]>()
    const unassignedJobs: FlowDispatchJob[] = []
    for (const job of mappedJobs) {
      if (job.runnerId && (job.status === 'claimed' || job.status === 'running')) {
        const list = jobsByRunnerId.get(job.runnerId) ?? []
        list.push(job)
        jobsByRunnerId.set(job.runnerId, list)
      } else if (job.status === 'queued' || job.status === 'interrupted') {
        unassignedJobs.push(job)
      }
    }

    const connectedWorkstations: ActiveMachineOverview[] = rpcRunners
      .filter((r) => r.environment === 'local')
      .map((r) => ({
        kind: 'workstation',
        id: r.id,
        displayName: r.displayName,
        ownerLabel: r.userId,
        status: r.status,
        runnerId: r.id,
        sandboxId: null,
        environment: 'local',
        runtimeKind: r.runtimeKind,
        providerKind: r.runtimeKind,
        muxBackend: r.muxBackend === 'herdr' || r.muxBackend === 'tmux' ? r.muxBackend : null,
        muxSession: DEFAULT_FLOWS_SESSION,
        defaultHarness: null,
        activeJobs: r.activeJobs,
        maxConcurrency: r.maxConcurrency,
        lastHeartbeatAt: r.lastHeartbeatAt,
        runningFlows: jobsByRunnerId.get(r.id) ?? [],
      }))

    const remoteRunnersBySandbox = new Map(
      rpcRunners
        .filter((r) => r.environment === 'remote' && r.sandboxId)
        .map((r) => [r.sandboxId!, r]),
    )
    const activeSandboxes: ActiveMachineOverview[] = rpcSandboxes.map((sb) => {
      const matchedRunner = remoteRunnersBySandbox.get(sb.id) ?? null
      return {
        kind: 'sandbox',
        id: sb.id,
        displayName: sb.externalRef,
        ownerLabel: null,
        status: sb.status,
        runnerId: matchedRunner?.id ?? null,
        sandboxId: sb.id,
        environment: sb.environment,
        runtimeKind: sb.runtimeKind,
        providerKind: sb.runtimeKind,
        muxBackend: null,
        muxSession: null,
        defaultHarness: null,
        activeJobs: matchedRunner?.activeJobs ?? 0,
        maxConcurrency: matchedRunner?.maxConcurrency ?? 1,
        lastHeartbeatAt: matchedRunner?.lastHeartbeatAt ?? sb.lastActiveAt,
        runningFlows: matchedRunner ? (jobsByRunnerId.get(matchedRunner.id) ?? []) : [],
      }
    })

    for (const r of rpcRunners.filter((item) => item.environment === 'remote')) {
      if (r.sandboxId && activeSandboxes.some((s) => s.sandboxId === r.sandboxId)) continue
      activeSandboxes.push({
        kind: 'sandbox',
        id: r.id,
        displayName: r.displayName,
        ownerLabel: null,
        status: r.status,
        runnerId: r.id,
        sandboxId: r.sandboxId,
        environment: 'remote',
        runtimeKind: r.runtimeKind,
        providerKind: r.runtimeKind,
        muxBackend: r.muxBackend === 'herdr' || r.muxBackend === 'tmux' ? r.muxBackend : null,
        muxSession: null,
        defaultHarness: null,
        activeJobs: r.activeJobs,
        maxConcurrency: r.maxConcurrency,
        lastHeartbeatAt: r.lastHeartbeatAt,
        runningFlows: jobsByRunnerId.get(r.id) ?? [],
      })
    }

    return {
      organizationId: org.id,
      organizationSlug: org.slug,
      connectedWorkstations,
      activeSandboxes,
      unassignedJobs,
      activeJobs: mappedJobs,
      policy,
      workstation,
    }
  }
}

// Helpers ---------------------------------------------------------------------
function mapConnectJobToDispatchJob(job: ConnectExecutionJobView): FlowDispatchJob {
  const statusMap: Record<ConnectExecutionJobView['status'], FlowDispatchJob['status']> = {
    queued: 'queued',
    leased: 'claimed',
    running: 'running',
    completed: 'completed',
    failed: 'failed',
    canceled: 'canceled',
    interrupted: 'interrupted',
  }
  return {
    id: job.id,
    organizationId: job.organizationId,
    workspaceId: job.workspaceId,
    workspaceKey: job.workspaceKey,
    targetUserId: job.targetUserId ?? 'remote',
    requestedByUserId: job.requestedByUserId ?? 'system',
    flowRunId: job.flowRunId,
    parentFlowRunId: job.parentFlowRunId,
    executorType: 'bot',
    executorId: `bot_${job.organizationId}`,
    attributedUserId: job.targetUserId,
    externalAuthorRef: null,
    repoUrl: job.repoUrl,
    repoSlug: job.repoSlug,
    branchName: job.branchName,
    flowName: job.flowName,
    prompt: job.prompt,
    command: job.command,
    sourceKind:
      job.sourceKind === 'web' ||
      job.sourceKind === 'cli' ||
      job.sourceKind === 'webhook' ||
      job.sourceKind === 'ticket'
        ? job.sourceKind
        : 'web',
    externalRef: job.externalRef,
    executionTarget: job.assignedEnvironment === 'local' ? 'local' : 'remote',
    assignedTarget: job.assignedEnvironment === 'local' ? 'local' : 'remote',
    targetSandboxId: job.sandboxId,
    workstationConfigSha256: null,
    runnerId: job.runnerId,
    sandboxSessionId: null,
    muxBackend: null,
    muxSession: null,
    muxWindow: null,
    harnessKind: job.runtimeKind,
    conversationId: job.currentPhase,
    status: statusMap[job.status],
    leaseToken: null,
    leaseExpiresAt: null,
    attemptCount: 1,
    maxAttempts: 3,
    errorMessage: job.errorMessage,
    resultFlowPath: null,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    updatedAt: job.updatedAt,
  }
}

function mapConnectRunnerToSandboxRunner(runner: ConnectRunnerView): SandboxRunner {
  return {
    id: runner.id,
    organizationId: runner.organizationId,
    userId: runner.userId,
    sandboxId: runner.sandboxId,
    environment: runner.environment,
    runnerKey: runner.runnerKey,
    displayName: runner.displayName,
    muxBackend: runner.muxBackend === 'tmux' ? 'tmux' : 'herdr',
    muxSession: DEFAULT_FLOWS_SESSION,
    defaultHarness: null,
    maxConcurrency: runner.maxConcurrency,
    activeJobs: runner.activeJobs,
    workstationConfigSha256: null,
    status:
      runner.status === 'online' ? 'online' : runner.status === 'draining' ? 'draining' : 'offline',
    lastHeartbeatAt: runner.lastHeartbeatAt,
    leaseExpiresAt: runner.presenceExpiresAt,
    createdAt: runner.createdAt,
    updatedAt: runner.updatedAt,
  }
}

function isConnectNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = (error as { code?: unknown }).code
  if (code === 5 || code === 'not_found') return true
  const msg = error instanceof Error ? error.message.toLowerCase() : ''
  return msg.includes('not found')
}
