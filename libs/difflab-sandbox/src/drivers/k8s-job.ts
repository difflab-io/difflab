import * as k8s from '@kubernetes/client-node'
import {
  defineSandboxRuntime,
  type AcquireSandboxRequest,
  type SandboxHandle,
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
  isK8sNotFound,
  parseNamespacedRef,
  sanitizeK8sName,
} from './k8s-client.js'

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
