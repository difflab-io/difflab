// Types -----------------------------------------------------------------------
/** Execution environment where a runner or sandbox operates (`local` or `remote`). */
export type ExecutionEnvironment = 'local' | 'remote'

/** Orthogonal sandbox isolation runtime kind (`host`, `docker`, `k8s-job`, or `agent-sandbox`). */
export type SandboxRuntimeKind = 'host' | 'docker' | 'k8s-job' | 'agent-sandbox'

/** Remote sandbox runtime kind supported by `SandboxRuntime` drivers. */
export type RemoteSandboxRuntimeKind = Exclude<SandboxRuntimeKind, 'host'>

/** Requested placement target for a dispatched job (`auto`, `local`, or `remote`). */
export type TargetEnvironment = 'auto' | 'local' | 'remote'

/** Workload kind seam supported by `difflab-sandbox-api`. */
export type SandboxJobKind = 'sandbox_flow' | 'ci_job'

/** Lifecycle state of a provisioned sandbox. */
export type SandboxLifecycleStatus = 'provisioning' | 'ready' | 'hibernated' | 'terminated'

/** Request payload passed to `SandboxRuntime.acquire`. */
export type AcquireSandboxRequest = {
  readonly sandboxId: string
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly jobId?: string | null
  readonly image?: string
  readonly runtimeClass?: string
  readonly namespace?: string
  readonly env?: Readonly<Record<string, string>>
  readonly command?: readonly string[]
  readonly workdir?: string
  readonly bindMounts?: readonly { readonly hostPath: string; readonly containerPath: string }[]
  readonly labels?: Readonly<Record<string, string>>
}

/** Handle returned after `SandboxRuntime.acquire` provisions or resumes a sandbox. */
export type SandboxHandle = {
  readonly externalRef: string
  readonly runtimeKind: RemoteSandboxRuntimeKind
  readonly runtimeClass: string
  readonly status: SandboxLifecycleStatus
  readonly image: string
}

/** Current live status returned by `SandboxRuntime.status`. */
export type SandboxStatusInfo = {
  readonly externalRef: string
  readonly status: SandboxLifecycleStatus
  readonly exitCode?: number | null
  readonly message?: string
}

/** Pluggable zero-SSH compute driver contract (`docker`, `k8s-job`, `agent-sandbox`). */
export interface SandboxRuntime {
  kind(): RemoteSandboxRuntimeKind
  acquire(req: AcquireSandboxRequest): Promise<SandboxHandle>
  status(externalRef: string): Promise<SandboxStatusInfo>
  release(externalRef: string, options?: { readonly hibernate?: boolean }): Promise<void>
}

/** Minimal pub/sub wakeup contract backed by Postgres `LISTEN/NOTIFY` with a NATS JetStream seam. */
export interface WakeBus {
  publish(channel: string, payload: Uint8Array): Promise<void>
  subscribe(channel: string, handler: (payload: Uint8Array) => void): Promise<() => Promise<void>>
  close(): Promise<void>
}

/** Signed `standardwebhooks` callback payload emitted by `difflab-sandbox-api` to `difflab-web`. */
export type SandboxCallbackPayload = {
  readonly event:
    | 'job.queued'
    | 'job.leased'
    | 'job.running'
    | 'job.phase_changed'
    | 'job.completed'
    | 'job.failed'
    | 'job.canceled'
    | 'job.interrupted'
  readonly jobId: string
  readonly flowRunId: string
  readonly parentFlowRunId: string | null
  readonly organizationId: string
  readonly workspaceId: string | null
  readonly workspaceKey: string
  readonly flowName: string
  readonly jobKind: SandboxJobKind
  readonly status:
    'queued' | 'leased' | 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted'
  readonly environment: ExecutionEnvironment | null
  readonly runtimeKind: SandboxRuntimeKind | null
  readonly runnerId: string | null
  readonly sandboxId: string | null
  readonly currentPhase: string | null
  readonly branchName: string | null
  readonly repoSlug: string | null
  readonly externalRef: string | null
  readonly targetUserId: string | null
  readonly requestedByUserId: string | null
  readonly exitCode: number | null
  readonly errorMessage: string | null
  readonly logTail: string | null
  readonly requestId: string | null
  readonly usage: {
    readonly durationMs?: number | null
    readonly tokensInput?: number | null
    readonly tokensOutput?: number | null
    readonly tokensCached?: number | null
    readonly costUsdMicros?: number | null
    readonly modelUsage?: Array<{
      readonly harness?: string | null
      readonly provider?: string | null
      readonly model: string
      readonly tokensInput?: number
      readonly tokensOutput?: number
      readonly tokensCached?: number
      readonly costUsdMicros?: number
    }>
  } | null
  readonly metadata: Record<string, unknown> | null
  readonly timestamp: string
}

// API -------------------------------------------------------------------------
/** Define a declarative Vite-style `SandboxRuntime` driver. */
export function defineSandboxRuntime(runtime: SandboxRuntime): SandboxRuntime {
  return runtime
}

/** Define a declarative Vite-style `WakeBus` implementation. */
export function defineWakeBus(bus: WakeBus): WakeBus {
  return bus
}
