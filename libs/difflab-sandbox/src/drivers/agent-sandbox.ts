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
import {
  createBunAwareK8sClient,
  DEFAULT_K8S_NAMESPACE,
  DEFAULT_SANDBOX_GID,
  DEFAULT_SANDBOX_IMAGE,
  DEFAULT_SANDBOX_UID,
  isK8sAlreadyExists,
  isK8sNotFound,
  parseNamespacedRef,
  sanitizeK8sName,
} from './k8s-client.js'

// Constants -------------------------------------------------------------------
const AGENT_SANDBOX_GROUP = 'agents.x-k8s.io'
const AGENT_SANDBOX_VERSION = 'v1beta1'
const AGENT_SANDBOX_PLURAL = 'sandboxes'

// Types -----------------------------------------------------------------------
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
