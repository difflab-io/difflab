import {
  defineSandboxProvider,
  type ProviderAcquireResult,
  type SandboxProvider,
} from 'difflab-sandbox/provider'
import { buildMuxAttachCommand } from 'difflab-sandbox/workstation'
import { createLibLogger } from 'utils/logx'
import { GceComputeClient, type GceComputeClientOptions } from './client.js'
import { GceProviderConfigError } from './errors.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'gce-sandbox-provider'])

// Types -----------------------------------------------------------------------
/** Configuration options for `gceSandboxProvider`. */
export type GceSandboxProviderOptions = GceComputeClientOptions

// API -------------------------------------------------------------------------
/** Standalone Google Compute Engine `SandboxProvider` factory (`kind = 'gce'`). */
export const gceSandboxProvider = defineSandboxProvider<GceSandboxProviderOptions>({
  kind: 'gce',
  create(options) {
    if (!options.project.trim() || !options.zone.trim()) {
      throw new GceProviderConfigError('gceSandboxProvider requires non-empty project and zone')
    }
    const client = new GceComputeClient(options)

    return {
      async acquire(input): Promise<ProviderAcquireResult> {
        logger.info('Acquiring GCE sandbox', {
          orgSlug: input.orgSlug,
          instanceName: input.instanceName,
          hasRunnerToken: Boolean(input.runnerToken),
        })
        const vm = await client.ensureRunningVm({
          instanceName: input.instanceName,
          mergedMiseToml: input.mergedMiseToml,
          fnoxToml: input.fnoxToml,
          runnerToken: input.runnerToken,
          apiUrl: input.apiUrl,
          wsUrl: input.wsUrl,
          muxBackend: input.muxBackend,
          muxSession: input.muxSession,
          orgSlug: input.orgSlug,
          workspaceKey: input.workspaceKey,
          userId: input.userId,
        })
        return {
          externalId: vm.externalId,
          instanceName: vm.instanceName,
          sshHost: vm.sshHost,
          sshPort: vm.sshPort,
          sshUser: vm.sshUser,
          proxyCommand: vm.proxyCommand,
          attachCommand: buildMuxAttachCommand(input.muxBackend, input.muxSession),
          status: vm.status,
        }
      },

      async status(externalId): Promise<'ready' | 'stopped' | 'missing'> {
        return await client.getVmStatus(externalId)
      },

      async release(externalId): Promise<void> {
        await client.stopVm(externalId)
      },
    }
  },
})

/** Construct a GCE `SandboxProvider` from standard `GCP_*` / `DIFFLAB_GCE_*` environment variables. */
export function createGceSandboxProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: typeof fetch,
): SandboxProvider {
  const project = env.DIFFLAB_GCE_PROJECT?.trim() || env.GCP_PROJECT?.trim() || ''
  const zone = env.DIFFLAB_GCE_ZONE?.trim() || env.GCP_ZONE?.trim() || 'us-central1-a'
  if (!project) {
    throw new GceProviderConfigError(
      'DIFFLAB_GCE_PROJECT (or GCP_PROJECT) is required for gceSandboxProvider',
    )
  }
  const diskSizeRaw = Number(env.DIFFLAB_GCE_DISK_SIZE_GB || 50)
  const idleRaw = Number(env.DIFFLAB_GCE_IDLE_SHUTDOWN_MINUTES || 30)
  const tags = (env.DIFFLAB_GCE_TAGS ?? 'difflab-sandbox')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

  return gceSandboxProvider({
    project,
    zone,
    instanceTemplate:
      env.DIFFLAB_GCE_INSTANCE_TEMPLATE?.trim() || env.VM_TEMPLATE_SELF_LINK?.trim() || undefined,
    machineType: env.DIFFLAB_GCE_MACHINE_TYPE?.trim() || 'e2-standard-4',
    diskSizeGb: Number.isFinite(diskSizeRaw) && diskSizeRaw > 0 ? diskSizeRaw : 50,
    sourceImage: env.DIFFLAB_GCE_SOURCE_IMAGE?.trim() || undefined,
    network: env.DIFFLAB_GCE_NETWORK?.trim() || undefined,
    subnetwork: env.DIFFLAB_GCE_SUBNETWORK?.trim() || undefined,
    serviceAccountEmail: env.DIFFLAB_GCE_SERVICE_ACCOUNT?.trim() || undefined,
    tags,
    idleShutdownMinutes: Number.isFinite(idleRaw) && idleRaw > 0 ? idleRaw : 30,
    sshUser: env.DIFFLAB_GCE_SSH_USER?.trim() || undefined,
    proxyCommandTemplate: env.DIFFLAB_GCE_PROXY_COMMAND_TEMPLATE?.trim() || undefined,
    accessToken: env.GCP_ACCESS_TOKEN?.trim() || undefined,
    computeBaseUrl: env.DIFFLAB_GCE_API_BASE_URL?.trim() || undefined,
    fetchImpl,
  })
}
