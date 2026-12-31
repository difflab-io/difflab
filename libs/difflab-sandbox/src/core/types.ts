// Types -----------------------------------------------------------------------
/** Execution environment where a runner or sandbox operates (`local` workstation or `remote` Kubernetes). */
export type ExecutionEnvironment = 'local' | 'remote'

/** Orthogonal sandbox isolation runtime kind (`host`, `k8s-job`, or `agent-sandbox`). */
export type SandboxRuntimeKind = 'host' | 'k8s-job' | 'agent-sandbox'

/** Kubernetes compute runtime kinds supported by `SandboxRuntime` drivers. */
export type K8sSandboxRuntimeKind = Exclude<SandboxRuntimeKind, 'host'>

/** Requested placement target for a dispatched job (`auto`, `local`, or `remote`). */
export type TargetEnvironment = 'auto' | 'local' | 'remote'

/** Lifecycle state of a provisioned Kubernetes sandbox. */
export type SandboxLifecycleStatus = 'provisioning' | 'ready' | 'hibernated' | 'terminated'

/** Request payload passed to `SandboxRuntime.acquire`. */
export type AcquireSandboxRequest = {
  readonly sandboxId: string
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly jobId?: string | null
  readonly image?: string
  readonly imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never'
  readonly runtimeClass?: string
  readonly namespace?: string
  readonly templateName?: string
  readonly idleTtlSeconds?: number
  readonly env?: Readonly<Record<string, string>>
  readonly command?: readonly string[]
  readonly workdir?: string
  readonly labels?: Readonly<Record<string, string>>
}

/** Handle returned after `SandboxRuntime.acquire` provisions or resumes a Kubernetes sandbox. */
export type SandboxHandle = {
  readonly externalRef: string
  readonly runtimeKind: K8sSandboxRuntimeKind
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

/** Pluggable zero-SSH Kubernetes compute driver contract (`k8s-job`, `agent-sandbox`). */
export interface SandboxRuntime {
  kind(): K8sSandboxRuntimeKind
  acquire(req: AcquireSandboxRequest): Promise<SandboxHandle>
  status(externalRef: string): Promise<SandboxStatusInfo>
  release(externalRef: string, options?: { readonly hibernate?: boolean }): Promise<void>
}

/** Minimal pub/sub wakeup contract backed by Postgres `LISTEN/NOTIFY` or in-memory local listeners. */
export interface WakeBus {
  publish(channel: string, payload: Uint8Array): Promise<void>
  subscribe(channel: string, handler: (payload: Uint8Array) => void): Promise<() => Promise<void>>
  close(): Promise<void>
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
