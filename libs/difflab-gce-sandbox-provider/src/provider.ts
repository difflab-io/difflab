import type {
  ProviderAcquireInput,
  ProviderAcquireResult,
  SandboxProvider,
} from 'difflab-sandbox/provider'
import { buildMuxAttachCommand } from 'difflab-sandbox/workstation'
import { createLibLogger } from 'utils/logx'
import { GceComputeClient, type GceComputeClientOptions } from './client.js'
import { GceProviderConfigError } from './errors.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger('gce-sandbox-provider')

// Types -----------------------------------------------------------------------
/** Configuration options for `GceSandboxProvider`. */
export type GceSandboxProviderOptions = GceComputeClientOptions

// API -------------------------------------------------------------------------
/** Standalone Google Compute Engine `SandboxProvider` implementation (`kind = 'gce'`). */
export class GceSandboxProvider implements SandboxProvider {
  readonly kind = 'gce' as const
  private readonly client: GceComputeClient

  private constructor(client: GceComputeClient) {
    this.client = client
  }

  /** Construct a `GceSandboxProvider` from explicit GCE project/zone options. */
  static withOptions(options: GceSandboxProviderOptions): GceSandboxProvider {
    if (!options.project.trim() || !options.zone.trim()) {
      throw new GceProviderConfigError('GceSandboxProvider requires non-empty project and zone')
    }
    return new GceSandboxProvider(new GceComputeClient(options))
  }

  /** Construct a `GceSandboxProvider` from standard `GCP_*` / `DIFFLAB_GCE_*` environment variables. */
  static fromEnv(
    env: NodeJS.ProcessEnv = process.env,
    fetchImpl?: typeof fetch,
  ): GceSandboxProvider {
    const project = env.DIFFLAB_GCE_PROJECT?.trim() || env.GCP_PROJECT?.trim() || ''
    const zone = env.DIFFLAB_GCE_ZONE?.trim() || env.GCP_ZONE?.trim() || 'us-central1-a'
    if (!project) {
      throw new GceProviderConfigError(
        'DIFFLAB_GCE_PROJECT (or GCP_PROJECT) is required for GceSandboxProvider',
      )
    }
    const diskSizeRaw = Number(env.DIFFLAB_GCE_DISK_SIZE_GB || 50)
    const idleRaw = Number(env.DIFFLAB_GCE_IDLE_SHUTDOWN_MINUTES || 30)
    const tags = (env.DIFFLAB_GCE_TAGS ?? 'difflab-sandbox')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)

    return GceSandboxProvider.withOptions({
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

  /** Provision or wake a persistent user GCE VM and propagate runner bootstrap metadata. */
  async acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult> {
    logger.info('Acquiring GCE sandbox', {
      orgSlug: input.orgSlug,
      instanceName: input.instanceName,
      hasRunnerToken: Boolean(input.runnerToken),
    })
    const vm = await this.client.ensureRunningVm({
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
  }

  /** Query GCE instance state mapped to `ready | stopped | missing`. */
  async status(externalId: string): Promise<'ready' | 'stopped' | 'missing'> {
    return await this.client.getVmStatus(externalId)
  }

  /** Stop the GCE instance without deleting its persistent disk. */
  async release(externalId: string): Promise<void> {
    await this.client.stopVm(externalId)
  }
}
