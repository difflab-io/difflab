import { readFileSync } from 'node:fs'
import * as k8s from '@kubernetes/client-node'
import {
  defineSandboxRuntime,
  type AcquireSandboxRequest,
  type SandboxHandle,
  type SandboxLifecycleStatus,
  type SandboxRuntime,
  type SandboxStatusInfo,
} from '../core/types.js'
import { SandboxRuntimeError } from '../errors.js'
import { filterSandboxContainerEnv } from './env-filter.js'

// Constants -------------------------------------------------------------------
const DEFAULT_K8S_NAMESPACE = 'difflab-sandboxes'
const DEFAULT_SANDBOX_IMAGE = 'ghcr.io/difflab-io/difflab-sandbox-runner:latest'
const DEFAULT_SANDBOX_UID = 10001
const DEFAULT_SANDBOX_GID = 10001
const AGENT_SANDBOX_GROUP = 'agents.x-k8s.io'
const AGENT_SANDBOX_VERSION = 'v1beta1'
const AGENT_SANDBOX_PLURAL = 'sandboxes'

// Types -----------------------------------------------------------------------
/** Minimal Kubernetes BatchV1 client subset required by `k8s-job` driver (injectable for unit testing). */
export type K8sBatchClient = {
  createNamespacedJob(params: { namespace: string; body: k8s.V1Job }): Promise<unknown>
  readNamespacedJob(params: { name: string; namespace: string }): Promise<k8s.V1Job>
  deleteNamespacedJob(params: {
    name: string
    namespace: string
    propagationPolicy?: string
  }): Promise<unknown>
}

/** Minimal Kubernetes CustomObjects client subset required by `agent-sandbox` driver (injectable for unit testing). */
export type K8sCustomObjectsClient = {
  createNamespacedCustomObject(params: {
    group: string
    version: string
    namespace: string
    plural: string
    body: Record<string, unknown>
  }): Promise<unknown>
  getNamespacedCustomObject(params: {
    group: string
    version: string
    namespace: string
    plural: string
    name: string
  }): Promise<Record<string, unknown>>
  patchNamespacedCustomObject(
    params: {
      group: string
      version: string
      namespace: string
      plural: string
      name: string
      body: Record<string, unknown>
    },
    options?: k8s.ConfigurationOptions,
  ): Promise<unknown>
  deleteNamespacedCustomObject(params: {
    group: string
    version: string
    namespace: string
    plural: string
    name: string
  }): Promise<unknown>
}

/** Configuration options for `createK8sJobSandboxRuntime`. */
export type K8sJobSandboxRuntimeOptions = {
  readonly namespace?: string
  readonly defaultImage?: string
  readonly runtimeClass?: string
  readonly imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never'
  readonly ttlSecondsAfterFinished?: number
  readonly activeDeadlineSeconds?: number
  readonly batchClient?: K8sBatchClient
}

/** Configuration options for `createAgentSandboxRuntime`. */
export type AgentSandboxRuntimeOptions = {
  readonly namespace?: string
  readonly defaultImage?: string
  readonly runtimeClass?: string
  readonly imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never'
  readonly workspaceStorageSize?: string
  readonly idleTtlSeconds?: number
  readonly customObjectsClient?: K8sCustomObjectsClient
}

// API -------------------------------------------------------------------------
/**
 * Build the zero-CRD Kubernetes `batch/v1` `Job` manifest for `k8s-job` execution.
 * Runs non-root (`10001:10001`) with `automountServiceAccountToken: false`, zero inbound ports,
 * zero `sshd`, and stripped control-plane secrets.
 */
export function buildK8sJobManifest(
  req: AcquireSandboxRequest,
  options: {
    readonly namespace: string
    readonly defaultImage: string
    readonly runtimeClass?: string
    readonly imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never'
    readonly ttlSecondsAfterFinished?: number
    readonly activeDeadlineSeconds?: number
  },
): k8s.V1Job {
  const name = sanitizeK8sName(`difflab-job-${req.jobId ?? req.sandboxId}`)
  const image = req.image?.trim() || options.defaultImage
  const runtimeClass = req.runtimeClass?.trim() || options.runtimeClass?.trim()
  const imagePullPolicy = req.imagePullPolicy ?? options.imagePullPolicy ?? 'IfNotPresent'
  const safeEnv = filterSandboxContainerEnv(req.env)
  const labels: Record<string, string> = {
    'app.kubernetes.io/managed-by': 'difflab-web',
    'difflab.io/sandbox-id': sanitizeK8sName(req.sandboxId),
    'difflab.io/organization-id': sanitizeK8sName(req.organizationId),
    ...(req.jobId ? { 'difflab.io/job-id': sanitizeK8sName(req.jobId) } : {}),
    ...req.labels,
  }

  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name,
      namespace: req.namespace?.trim() || options.namespace,
      labels,
    },
    spec: {
      backoffLimit: 0,
      ttlSecondsAfterFinished: options.ttlSecondsAfterFinished ?? 600,
      activeDeadlineSeconds: options.activeDeadlineSeconds ?? 3600,
      template: {
        metadata: { labels },
        spec: {
          restartPolicy: 'Never',
          automountServiceAccountToken: false,
          ...(runtimeClass && runtimeClass !== 'default' ? { runtimeClassName: runtimeClass } : {}),
          securityContext: {
            runAsNonRoot: true,
            runAsUser: DEFAULT_SANDBOX_UID,
            runAsGroup: DEFAULT_SANDBOX_GID,
            fsGroup: DEFAULT_SANDBOX_GID,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          containers: [
            {
              name: 'runner',
              image,
              imagePullPolicy,
              command:
                req.command && req.command.length > 0
                  ? [...req.command]
                  : [
                      'difflab',
                      'sandbox',
                      'up',
                      '--env',
                      'remote',
                      '--mux',
                      'tmux',
                      '--once',
                      '--claim-timeout-ms',
                      '60000',
                    ],
              env: Object.entries(safeEnv).map(([k, v]) => ({ name: k, value: v })),
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ['ALL'] },
                readOnlyRootFilesystem: false,
              },
            },
          ],
        },
      },
    },
  }
}

/**
 * Create the zero-CRD Kubernetes Job `SandboxRuntime` driver (`@kubernetes/client-node` `BatchV1Api`).
 */
export function createK8sJobSandboxRuntime(
  options: K8sJobSandboxRuntimeOptions = {},
): SandboxRuntime {
  const namespace = options.namespace?.trim() || DEFAULT_K8S_NAMESPACE
  const defaultImage = options.defaultImage?.trim() || DEFAULT_SANDBOX_IMAGE
  const defaultRuntimeClass = options.runtimeClass?.trim() || 'default'
  const defaultPullPolicy = options.imagePullPolicy ?? 'IfNotPresent'

  const getBatchClient = (): K8sBatchClient => {
    if (options.batchClient) return options.batchClient
    return createBunAwareK8sClient(k8s.BatchV1Api) as unknown as K8sBatchClient
  }

  return defineSandboxRuntime({
    kind() {
      return 'k8s-job'
    },

    async acquire(req: AcquireSandboxRequest): Promise<SandboxHandle> {
      const targetNs = req.namespace?.trim() || namespace
      const manifest = buildK8sJobManifest(req, {
        namespace: targetNs,
        defaultImage,
        runtimeClass: req.runtimeClass ?? defaultRuntimeClass,
        imagePullPolicy: req.imagePullPolicy ?? defaultPullPolicy,
        ttlSecondsAfterFinished: options.ttlSecondsAfterFinished,
        activeDeadlineSeconds: options.activeDeadlineSeconds,
      })
      const jobName = manifest.metadata!.name!

      try {
        await getBatchClient().createNamespacedJob({ namespace: targetNs, body: manifest })
      } catch (error) {
        throw new SandboxRuntimeError(
          `Failed to create Kubernetes Job ${targetNs}/${jobName}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }

      return {
        externalRef: `${targetNs}/${jobName}`,
        runtimeKind: 'k8s-job',
        runtimeClass: req.runtimeClass?.trim() || defaultRuntimeClass,
        status: 'provisioning',
        image: manifest.spec!.template.spec!.containers[0]!.image!,
      }
    },

    async status(externalRef: string): Promise<SandboxStatusInfo> {
      const { ns, name } = parseNamespacedRef(externalRef, namespace)
      try {
        const job = await getBatchClient().readNamespacedJob({ name, namespace: ns })
        const st = job.status
        if ((st?.succeeded ?? 0) > 0) {
          return { externalRef, status: 'terminated', exitCode: 0 }
        }
        if ((st?.failed ?? 0) > 0) {
          return { externalRef, status: 'terminated', exitCode: 1 }
        }
        if ((st?.active ?? 0) > 0) {
          return { externalRef, status: 'ready', exitCode: null }
        }
        return { externalRef, status: 'provisioning', exitCode: null }
      } catch (error) {
        if (isK8sNotFound(error)) {
          return { externalRef, status: 'terminated', exitCode: null }
        }
        throw new SandboxRuntimeError(
          `Failed to inspect Kubernetes Job ${externalRef}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    },

    async release(externalRef: string): Promise<void> {
      const { ns, name } = parseNamespacedRef(externalRef, namespace)
      try {
        await getBatchClient().deleteNamespacedJob({
          name,
          namespace: ns,
          propagationPolicy: 'Background',
        })
      } catch (error) {
        if (isK8sNotFound(error)) return
        throw new SandboxRuntimeError(
          `Failed to delete Kubernetes Job ${externalRef}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    },
  })
}

/**
 * Build the `kubernetes-sigs/agent-sandbox` (`agents.x-k8s.io/v1beta1`, `kind: Sandbox`) Custom Resource
 * with gVisor/Kata `runtimeClassName`, persistent workspace PVC template, non-root `10001:10001`
 * securityContext, `operatingMode: Running`, `shutdownPolicy: Delete`, `service: false`, and zero SSH.
 */
export function buildAgentSandboxManifest(
  req: AcquireSandboxRequest,
  options: {
    readonly namespace: string
    readonly defaultImage: string
    readonly runtimeClass: string
    readonly imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never'
    readonly workspaceStorageSize: string
    readonly idleTtlSeconds?: number
    readonly nowMs?: number
  },
): Record<string, unknown> {
  const name = sanitizeK8sName(`difflab-asb-${req.sandboxId}`)
  const image = req.image?.trim() || options.defaultImage
  const runtimeClass = req.runtimeClass?.trim() || options.runtimeClass
  const imagePullPolicy = req.imagePullPolicy ?? options.imagePullPolicy ?? 'IfNotPresent'
  const idleTtlSeconds = req.idleTtlSeconds ?? options.idleTtlSeconds
  const shutdownTime =
    idleTtlSeconds && idleTtlSeconds > 0
      ? new Date((options.nowMs ?? Date.now()) + idleTtlSeconds * 1_000).toISOString()
      : undefined
  const safeEnv = filterSandboxContainerEnv(req.env)
  const labels: Record<string, string> = {
    'app.kubernetes.io/managed-by': 'difflab-web',
    'difflab.io/sandbox-id': sanitizeK8sName(req.sandboxId),
    'difflab.io/organization-id': sanitizeK8sName(req.organizationId),
    ...(req.jobId ? { 'difflab.io/job-id': sanitizeK8sName(req.jobId) } : {}),
    ...req.labels,
  }

  return {
    apiVersion: `${AGENT_SANDBOX_GROUP}/${AGENT_SANDBOX_VERSION}`,
    kind: 'Sandbox',
    metadata: {
      name,
      namespace: req.namespace?.trim() || options.namespace,
      labels,
    },
    spec: {
      operatingMode: 'Running',
      service: false,
      shutdownPolicy: 'Delete',
      ...(shutdownTime ? { shutdownTime } : {}),
      persistentVolumeClaimRetentionPolicy: {
        whenDeleted: 'Delete',
      },
      podTemplate: {
        metadata: { labels },
        spec: {
          automountServiceAccountToken: false,
          ...(runtimeClass && runtimeClass !== 'default' ? { runtimeClassName: runtimeClass } : {}),
          securityContext: {
            runAsNonRoot: true,
            runAsUser: DEFAULT_SANDBOX_UID,
            runAsGroup: DEFAULT_SANDBOX_GID,
            fsGroup: DEFAULT_SANDBOX_GID,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          containers: [
            {
              name: 'runner',
              image,
              imagePullPolicy,
              command:
                req.command && req.command.length > 0
                  ? [...req.command]
                  : ['difflab', 'sandbox', 'up', '--env', 'remote', '--mux', 'tmux'],
              env: Object.entries(safeEnv).map(([k, v]) => ({ name: k, value: v })),
              volumeMounts: [{ name: 'workspace', mountPath: '/workspace' }],
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ['ALL'] },
              },
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: 'workspace' },
          spec: {
            accessModes: ['ReadWriteOnce'],
            resources: { requests: { storage: options.workspaceStorageSize } },
          },
        },
      ],
    },
  }
}

/**
 * Create the `kubernetes-sigs/agent-sandbox` (`Apache-2.0`, `v1beta1`) `SandboxRuntime` driver via
 * `@kubernetes/client-node` `CustomObjectsApi`. Supports gVisor/Kata `runtimeClassName`,
 * PVC-preserving hibernate (`operatingMode: Suspended`) / resume (`operatingMode: Running`),
 * and native `shutdownTime` idle TTL garbage collection.
 */
export function createAgentSandboxRuntime(
  options: AgentSandboxRuntimeOptions = {},
): SandboxRuntime {
  const namespace = options.namespace?.trim() || DEFAULT_K8S_NAMESPACE
  const defaultImage = options.defaultImage?.trim() || DEFAULT_SANDBOX_IMAGE
  const defaultRuntimeClass = options.runtimeClass?.trim() || 'gvisor'
  const defaultPullPolicy = options.imagePullPolicy ?? 'IfNotPresent'
  const workspaceStorageSize = options.workspaceStorageSize?.trim() || '1Gi'
  const defaultIdleTtlSeconds = options.idleTtlSeconds

  const getCustomClient = (): K8sCustomObjectsClient => {
    if (options.customObjectsClient) return options.customObjectsClient
    return createBunAwareK8sClient(k8s.CustomObjectsApi) as unknown as K8sCustomObjectsClient
  }

  return defineSandboxRuntime({
    kind() {
      return 'agent-sandbox'
    },

    async acquire(req: AcquireSandboxRequest): Promise<SandboxHandle> {
      const targetNs = req.namespace?.trim() || namespace
      const runtimeClass = req.runtimeClass?.trim() || defaultRuntimeClass
      const idleTtlSeconds = req.idleTtlSeconds ?? defaultIdleTtlSeconds
      const manifest = buildAgentSandboxManifest(req, {
        namespace: targetNs,
        defaultImage,
        runtimeClass,
        imagePullPolicy: req.imagePullPolicy ?? defaultPullPolicy,
        workspaceStorageSize,
        idleTtlSeconds,
      })
      const metadata = manifest.metadata as { name: string }
      const name = metadata.name

      try {
        await getCustomClient().createNamespacedCustomObject({
          group: AGENT_SANDBOX_GROUP,
          version: AGENT_SANDBOX_VERSION,
          namespace: targetNs,
          plural: AGENT_SANDBOX_PLURAL,
          body: manifest,
        })
      } catch (error) {
        if (isK8sAlreadyExists(error)) {
          // Resume a hibernated Sandbox CR by switching operatingMode back to Running (preserving PVC).
          const specPatch: Record<string, unknown> = { operatingMode: 'Running' }
          if (idleTtlSeconds && idleTtlSeconds > 0) {
            specPatch.shutdownTime = new Date(Date.now() + idleTtlSeconds * 1_000).toISOString()
          }
          await getCustomClient().patchNamespacedCustomObject(
            {
              group: AGENT_SANDBOX_GROUP,
              version: AGENT_SANDBOX_VERSION,
              namespace: targetNs,
              plural: AGENT_SANDBOX_PLURAL,
              name,
              body: { spec: specPatch },
            },
            k8s.setHeaderOptions('Content-Type', k8s.PatchStrategy.MergePatch),
          )
        } else {
          throw new SandboxRuntimeError(
            `Failed to acquire agent-sandbox CR ${targetNs}/${name}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          )
        }
      }

      return {
        externalRef: `${targetNs}/${name}`,
        runtimeKind: 'agent-sandbox',
        runtimeClass,
        status: 'provisioning',
        image: req.image?.trim() || defaultImage,
      }
    },

    async status(externalRef: string): Promise<SandboxStatusInfo> {
      const { ns, name } = parseNamespacedRef(externalRef, namespace)
      try {
        const obj = await getCustomClient().getNamespacedCustomObject({
          group: AGENT_SANDBOX_GROUP,
          version: AGENT_SANDBOX_VERSION,
          namespace: ns,
          plural: AGENT_SANDBOX_PLURAL,
          name,
        })
        const spec = (obj.spec as Record<string, unknown> | undefined) ?? {}
        const status = (obj.status as Record<string, unknown> | undefined) ?? {}
        const conditions = Array.isArray(status.conditions)
          ? (status.conditions as Array<Record<string, unknown>>)
          : []
        const readyCondition = conditions.find((c) => c.type === 'Ready')
        let mapped: SandboxLifecycleStatus = 'provisioning'
        if (spec.operatingMode === 'Suspended' || spec.replicas === 0) {
          mapped = 'hibernated'
        } else if (
          readyCondition?.status === 'True' ||
          status.readyReplicas === 1 ||
          status.phase === 'Running' ||
          status.phase === 'Ready'
        ) {
          mapped = 'ready'
        }
        return { externalRef, status: mapped, exitCode: null }
      } catch (error) {
        if (isK8sNotFound(error)) {
          return { externalRef, status: 'terminated', exitCode: null }
        }
        throw new SandboxRuntimeError(
          `Failed to inspect agent-sandbox CR ${externalRef}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    },

    async release(
      externalRef: string,
      releaseOptions?: { readonly hibernate?: boolean },
    ): Promise<void> {
      const { ns, name } = parseNamespacedRef(externalRef, namespace)
      try {
        if (releaseOptions?.hibernate) {
          await getCustomClient().patchNamespacedCustomObject(
            {
              group: AGENT_SANDBOX_GROUP,
              version: AGENT_SANDBOX_VERSION,
              namespace: ns,
              plural: AGENT_SANDBOX_PLURAL,
              name,
              body: { spec: { operatingMode: 'Suspended' } },
            },
            k8s.setHeaderOptions('Content-Type', k8s.PatchStrategy.MergePatch),
          )
          return
        }
        await getCustomClient().deleteNamespacedCustomObject({
          group: AGENT_SANDBOX_GROUP,
          version: AGENT_SANDBOX_VERSION,
          namespace: ns,
          plural: AGENT_SANDBOX_PLURAL,
          name,
        })
      } catch (error) {
        if (isK8sNotFound(error)) return
        throw new SandboxRuntimeError(
          `Failed to release agent-sandbox CR ${externalRef}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    },
  })
}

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

// Helpers ---------------------------------------------------------------------
function sanitizeK8sName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
  return cleaned || 'difflab-sandbox'
}

function parseNamespacedRef(externalRef: string, defaultNs: string): { ns: string; name: string } {
  const idx = externalRef.indexOf('/')
  if (idx > 0) {
    return { ns: externalRef.slice(0, idx), name: externalRef.slice(idx + 1) }
  }
  return { ns: defaultNs, name: externalRef }
}

function isK8sNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code =
    (error as { code?: unknown; statusCode?: unknown }).code ??
    (error as { statusCode?: unknown }).statusCode
  return code === 404 || (error instanceof Error && /\b404\b|not found/i.test(error.message))
}

function isK8sAlreadyExists(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code =
    (error as { code?: unknown; statusCode?: unknown }).code ??
    (error as { statusCode?: unknown }).statusCode
  return code === 409 || (error instanceof Error && /\b409\b|already exists/i.test(error.message))
}

/**
 * Construct a `@kubernetes/client-node` API client whose HTTP transport passes cluster CA and
 * optional client mTLS certs through Bun's native `fetch(..., { tls })` option.
 * Needed because `@kubernetes/client-node` v2 passes TLS CA via `undici` `dispatcher`, which Bun's
 * native `fetch` shim ignores inside in-cluster Kubernetes pods.
 */
function createBunAwareK8sClient<T>(ApiCtor: new (config: k8s.Configuration) => T): T {
  const kc = new k8s.KubeConfig()
  kc.loadFromDefault()
  const cluster = kc.getCurrentCluster()
  if (!cluster) {
    throw new SandboxRuntimeError('No active Kubernetes cluster found in KubeConfig')
  }
  const user = kc.getCurrentUser()
  const tlsOptions: Record<string, unknown> = {
    rejectUnauthorized: cluster.skipTLSVerify !== true,
  }
  const ca = resolvePemBuffer(cluster.caFile, cluster.caData)
  if (ca) tlsOptions.ca = ca
  const cert = resolvePemBuffer(user?.certFile, user?.certData)
  if (cert) tlsOptions.cert = cert
  const key = resolvePemBuffer(user?.keyFile, user?.keyData)
  if (key) tlsOptions.key = key

  const httpApi: k8s.HttpLibrary = {
    send(request: k8s.RequestContext) {
      const fetchInit: RequestInit & { tls?: Record<string, unknown> } = {
        method: request.getHttpMethod().toString(),
        body: request.getBody() as BodyInit | undefined,
        headers: request.getHeaders(),
        signal: request.getSignal(),
        tls: tlsOptions,
      }
      const promise = fetch(request.getUrl(), fetchInit).then((resp) => {
        const headers: Record<string, string> = {}
        resp.headers.forEach((value, name) => {
          headers[name] = value
        })
        return new k8s.ResponseContext(resp.status, headers, {
          text: () => resp.text(),
          binary: async () => Buffer.from(await resp.arrayBuffer()),
        })
      })
      return wrapK8sObservable(promise)
    },
  }

  const config = k8s.createConfiguration({
    baseServer: new k8s.ServerConfiguration(cluster.server, {}),
    authMethods: { default: kc },
    httpApi,
  })
  return new ApiCtor(config)
}

function wrapK8sObservable<T>(promise: Promise<T>): k8s.Observable<T> {
  return {
    toPromise: () => promise,
    pipe: <U>(callback: (value: T) => U | Promise<U>) => wrapK8sObservable(promise.then(callback)),
  } as unknown as k8s.Observable<T>
}

function resolvePemBuffer(filePath?: string, base64Data?: string): Buffer | undefined {
  if (base64Data) {
    return Buffer.from(base64Data, 'base64')
  }
  if (filePath) {
    return readFileSync(filePath)
  }
  return undefined
}
