import type { SandboxRuntime } from '../core/types.js'
import { SandboxRuntimeError } from '../errors.js'
import { createAgentSandboxRuntime } from './agent-sandbox.js'
import { DEFAULT_K8S_NAMESPACE, DEFAULT_SANDBOX_IMAGE } from './k8s-client.js'
import { createK8sJobSandboxRuntime } from './k8s-job.js'

// API -------------------------------------------------------------------------
export {
  buildAgentSandboxManifest,
  createAgentSandboxRuntime,
  type AgentSandboxRuntimeOptions,
  type K8sCustomObjectsClient,
} from './agent-sandbox.js'
export { filterSandboxContainerEnv, isForbiddenSandboxSecretKey } from './env-filter.js'
export {
  buildK8sJobManifest,
  createK8sJobSandboxRuntime,
  type K8sBatchClient,
  type K8sJobSandboxRuntimeOptions,
} from './k8s-job.js'

/**
 * Create a Kubernetes `SandboxRuntime` (`agent-sandbox` or `k8s-job`) from process environment.
 * Returns `null` when `SANDBOX_RUNTIME` is unset (e.g. zero-container local SQLite mode).
 */
export function createK8sSandboxRuntimeFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SandboxRuntime | null {
  const kind = env.SANDBOX_RUNTIME?.trim()
  if (!kind) return null
  const namespace = env.SANDBOX_NAMESPACE?.trim() || DEFAULT_K8S_NAMESPACE
  const runtimeClass = env.SANDBOX_RUNTIME_CLASS?.trim() || undefined
  const defaultImage = env.SANDBOX_DEFAULT_IMAGE?.trim() || DEFAULT_SANDBOX_IMAGE
  const rawPullPolicy = env.SANDBOX_IMAGE_PULL_POLICY?.trim()
  const imagePullPolicy =
    rawPullPolicy === 'Always' || rawPullPolicy === 'IfNotPresent' || rawPullPolicy === 'Never'
      ? rawPullPolicy
      : undefined
  const rawIdleTtl = env.SANDBOX_IDLE_TTL_SECONDS?.trim()
  const parsedIdleTtl = rawIdleTtl ? Number.parseInt(rawIdleTtl, 10) : undefined
  const idleTtlSeconds =
    parsedIdleTtl !== undefined && Number.isFinite(parsedIdleTtl) && parsedIdleTtl > 0
      ? parsedIdleTtl
      : undefined
  const workspaceStorageSize = env.SANDBOX_WORKSPACE_STORAGE_SIZE?.trim() || undefined

  if (kind === 'agent-sandbox') {
    return createAgentSandboxRuntime({
      namespace,
      runtimeClass,
      defaultImage,
      imagePullPolicy,
      workspaceStorageSize,
      idleTtlSeconds,
    })
  }
  if (kind === 'k8s-job') {
    return createK8sJobSandboxRuntime({
      namespace,
      runtimeClass,
      defaultImage,
      imagePullPolicy,
    })
  }
  throw new SandboxRuntimeError(
    `Unsupported SANDBOX_RUNTIME "${kind}": expected "agent-sandbox" or "k8s-job"`,
  )
}
