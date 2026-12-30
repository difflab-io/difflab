import { createLibLogger } from 'utils/logx'
import { GceComputeApiError } from './errors.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'gce-sandbox-provider'])
const DEFAULT_COMPUTE_BASE_URL = 'https://compute.googleapis.com/compute/v1'
const DEFAULT_METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'
const DEFAULT_MACHINE_TYPE = 'e2-standard-4'
const DEFAULT_DISK_SIZE_GB = 50
const DEFAULT_IMAGE_FAMILY = 'projects/ubuntu-os-cloud/global/images/family/ubuntu-2404-lts-amd64'
const DEFAULT_IDLE_SHUTDOWN_MINUTES = 30
const DEFAULT_OPERATION_WAIT_TIMEOUT_MS = 120_000

// Types -----------------------------------------------------------------------
/** Configuration options for `GceComputeClient`. */
export type GceComputeClientOptions = {
  readonly project: string
  readonly zone: string
  readonly instanceTemplate?: string
  readonly machineType?: string
  readonly diskSizeGb?: number
  readonly sourceImage?: string
  readonly network?: string
  readonly subnetwork?: string
  readonly serviceAccountEmail?: string
  readonly tags?: readonly string[]
  readonly idleShutdownMinutes?: number
  readonly sshUser?: string
  readonly sshPort?: number
  readonly proxyCommandTemplate?: string
  readonly accessToken?: string
  readonly computeBaseUrl?: string
  readonly metadataTokenUrl?: string
  readonly operationWaitTimeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

/** Metadata inputs injected into a GCE sandbox VM on creation or restart. */
export type EnsureRunningVmInput = {
  readonly instanceName: string
  readonly mergedMiseToml: string
  readonly fnoxToml: string | null
  readonly runnerToken?: string
  readonly apiUrl?: string
  readonly wsUrl?: string
  readonly muxBackend: 'herdr' | 'tmux'
  readonly muxSession: string
  readonly orgSlug: string
  readonly workspaceKey: string
  readonly userId: string
}

/** Result returned by `GceComputeClient.ensureRunningVm`. */
export type EnsureRunningVmResult = {
  readonly externalId: string
  readonly instanceName: string
  readonly status: 'ready' | 'bootstrapping'
  readonly created: boolean
  readonly sshHost: string | null
  readonly sshPort: number | null
  readonly sshUser: string | null
  readonly proxyCommand?: string
}

type GceInstanceResource = {
  id?: string
  name?: string
  status?: string
  metadata?: {
    fingerprint?: string
    items?: Array<{ key: string; value: string }>
  }
  networkInterfaces?: Array<{
    networkIP?: string
    accessConfigs?: Array<{ natIP?: string }>
  }>
}

type GceInstanceTemplateResource = {
  name?: string
  selfLink?: string
  properties?: {
    labels?: Record<string, string>
    metadata?: {
      items?: Array<{ key: string; value: string }>
    }
  }
}

type GceZoneOperation = {
  readonly name?: string
  readonly status?: string
  readonly operationType?: string
  readonly error?: {
    readonly errors?: ReadonlyArray<{
      readonly code?: string
      readonly message?: string
    }>
  }
  readonly httpErrorStatusCode?: number
  readonly httpErrorMessage?: string
}

// API -------------------------------------------------------------------------
/** Lightweight GCE Compute Engine REST v1 client for persistent Difflab sandbox VMs. */
export class GceComputeClient {
  private readonly project: string
  private readonly zone: string
  private readonly instanceTemplate?: string
  private readonly machineType: string
  private readonly diskSizeGb: number
  private readonly sourceImage: string
  private readonly network: string
  private readonly subnetwork?: string
  private readonly serviceAccountEmail?: string
  private readonly tags: readonly string[]
  private readonly idleShutdownMinutes: number
  private readonly sshUser?: string
  private readonly sshPort?: number
  private readonly proxyCommandTemplate?: string
  private readonly staticAccessToken?: string
  private readonly computeBaseUrl: string
  private readonly metadataTokenUrl: string
  private readonly operationWaitTimeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(options: GceComputeClientOptions) {
    this.project = options.project
    this.zone = options.zone
    this.instanceTemplate = options.instanceTemplate?.trim() || undefined
    this.machineType = options.machineType?.trim() || DEFAULT_MACHINE_TYPE
    this.diskSizeGb = options.diskSizeGb ?? DEFAULT_DISK_SIZE_GB
    this.sourceImage = options.sourceImage?.trim() || DEFAULT_IMAGE_FAMILY
    this.network = options.network?.trim() || 'global/networks/default'
    this.subnetwork = options.subnetwork?.trim() || undefined
    this.serviceAccountEmail = options.serviceAccountEmail?.trim() || undefined
    this.tags = options.tags ?? ['difflab-sandbox']
    this.idleShutdownMinutes = options.idleShutdownMinutes ?? DEFAULT_IDLE_SHUTDOWN_MINUTES
    this.sshUser = options.sshUser?.trim() || undefined
    this.sshPort = options.sshPort
    this.proxyCommandTemplate = options.proxyCommandTemplate?.trim() || undefined
    this.staticAccessToken = options.accessToken?.trim() || undefined
    this.computeBaseUrl = (options.computeBaseUrl ?? DEFAULT_COMPUTE_BASE_URL).replace(/\/+$/, '')
    this.metadataTokenUrl = options.metadataTokenUrl ?? DEFAULT_METADATA_TOKEN_URL
    this.operationWaitTimeoutMs =
      options.operationWaitTimeoutMs ?? DEFAULT_OPERATION_WAIT_TIMEOUT_MS
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  /** Ensure the persistent GCE VM exists, carries current runner metadata, and is running. */
  async ensureRunningVm(input: EnsureRunningVmInput): Promise<EnsureRunningVmResult> {
    const token = await this.getAccessToken()
    const instanceName = normalizeGceName(input.instanceName)
    const externalId = this.formatExternalId(instanceName)

    const existing = await this.getInstance(instanceName, token)
    if (!existing) {
      if (this.instanceTemplate) {
        const template = await this.getInstanceTemplate(this.instanceTemplate, token)
        const templateMetadata = template.properties?.metadata?.items ?? []
        const templateLabels = template.properties?.labels ?? {}
        const runnerMetadata = this.buildRunnerMetadataItems(
          input,
          instanceName,
          !hasStartupScript(templateMetadata),
        )
        const mergedMetadata = mergeMetadataItems(templateMetadata, runnerMetadata)
        const mergedLabels: Record<string, string> = {
          ...templateLabels,
          ...(templateLabels['managed-by'] ? {} : { 'managed-by': 'difflab' }),
          'difflab-org': normalizeGceLabel(input.orgSlug),
        }
        logger.info('Creating new persistent GCE sandbox VM from instance template', {
          project: this.project,
          zone: this.zone,
          instanceName,
          instanceTemplate: this.instanceTemplate,
          idleShutdownMinutes: this.idleShutdownMinutes,
        })
        await this.computeRequest(
          `/projects/${encodeURIComponent(this.project)}/zones/${encodeURIComponent(this.zone)}/instances?sourceInstanceTemplate=${encodeURIComponent(this.instanceTemplate)}`,
          'POST',
          token,
          {
            name: instanceName,
            labels: mergedLabels,
            metadata: {
              items: mergedMetadata,
            },
          },
        )
      } else {
        const metadataItems = this.buildRunnerMetadataItems(input, instanceName, true)
        logger.info('Creating new persistent GCE sandbox VM', {
          project: this.project,
          zone: this.zone,
          instanceName,
          machineType: this.machineType,
          idleShutdownMinutes: this.idleShutdownMinutes,
        })
        const createPayload = {
          name: instanceName,
          machineType: `zones/${this.zone}/machineTypes/${this.machineType}`,
          tags: { items: [...this.tags] },
          labels: {
            'managed-by': 'difflab',
            'difflab-org': normalizeGceLabel(input.orgSlug),
          },
          disks: [
            {
              boot: true,
              autoDelete: false,
              initializeParams: {
                sourceImage: this.sourceImage,
                diskSizeGb: String(this.diskSizeGb),
              },
            },
          ],
          networkInterfaces: [
            {
              network: this.network,
              ...(this.subnetwork ? { subnetwork: this.subnetwork } : {}),
            },
          ],
          ...(this.serviceAccountEmail
            ? {
                serviceAccounts: [
                  {
                    email: this.serviceAccountEmail,
                    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
                  },
                ],
              }
            : {}),
          metadata: {
            items: metadataItems,
          },
        }
        await this.computeRequest(
          `/projects/${encodeURIComponent(this.project)}/zones/${encodeURIComponent(this.zone)}/instances`,
          'POST',
          token,
          createPayload,
        )
      }
      return {
        externalId,
        instanceName,
        status: 'bootstrapping',
        created: true,
        sshHost: null,
        sshPort: this.sshPort ?? null,
        sshUser: this.sshUser ?? null,
        proxyCommand: this.renderProxyCommand(instanceName),
      }
    }

    // Rotate runner metadata without recreating the VM or persistent disk (and without clobbering template startup-script).
    const existingItems = existing.metadata?.items ?? []
    const metadataItems = this.buildRunnerMetadataItems(
      input,
      instanceName,
      !this.instanceTemplate && !hasStartupScript(existingItems),
    )
    const mergedItems = mergeMetadataItems(existingItems, metadataItems)
    const setMetaOp = await this.computeRequest(
      `/projects/${encodeURIComponent(this.project)}/zones/${encodeURIComponent(this.zone)}/instances/${encodeURIComponent(instanceName)}/setMetadata`,
      'POST',
      token,
      {
        fingerprint: existing.metadata?.fingerprint ?? '',
        items: mergedItems,
      },
    )
    await this.waitForZoneOperation(setMetaOp, token)

    const currentState = mapGceStatus(existing.status)
    if (currentState === 'stopped') {
      logger.info('Starting existing stopped GCE sandbox VM', {
        project: this.project,
        zone: this.zone,
        instanceName,
      })
      const startOp = await this.computeRequest(
        `/projects/${encodeURIComponent(this.project)}/zones/${encodeURIComponent(this.zone)}/instances/${encodeURIComponent(instanceName)}/start`,
        'POST',
        token,
      )
      await this.waitForZoneOperation(startOp, token)
    }

    const sshHost = extractInstanceIp(existing)
    return {
      externalId,
      instanceName,
      status: currentState === 'ready' ? 'ready' : 'bootstrapping',
      created: false,
      sshHost,
      sshPort: sshHost ? (this.sshPort ?? 22) : null,
      sshUser: sshHost ? (this.sshUser ?? 'openbase') : null,
      proxyCommand: this.renderProxyCommand(instanceName),
    }
  }

  /** Map a GCE instance's current status to `ready | stopped | missing`. */
  async getVmStatus(externalId: string): Promise<'ready' | 'stopped' | 'missing'> {
    const token = await this.getAccessToken()
    const { project, zone, instanceName } = this.parseExternalId(externalId)
    const instance = await this.getInstance(instanceName, token, project, zone)
    if (!instance) return 'missing'
    return mapGceStatus(instance.status)
  }

  /** Stop a running GCE VM without deleting its persistent disk. */
  async stopVm(externalId: string): Promise<void> {
    const token = await this.getAccessToken()
    const { project, zone, instanceName } = this.parseExternalId(externalId)
    logger.info('Stopping GCE sandbox VM (preserving persistent disk)', {
      project,
      zone,
      instanceName,
    })
    await this.computeRequest(
      `/projects/${encodeURIComponent(project)}/zones/${encodeURIComponent(zone)}/instances/${encodeURIComponent(instanceName)}/stop`,
      'POST',
      token,
    )
  }

  // Helpers -------------------------------------------------------------------
  private formatExternalId(instanceName: string): string {
    return `gce:${this.project}:${this.zone}:${instanceName}`
  }

  private parseExternalId(externalId: string): {
    project: string
    zone: string
    instanceName: string
  } {
    if (externalId.startsWith('gce:')) {
      const parts = externalId.split(':')
      if (parts.length >= 4 && parts[1] && parts[2] && parts[3]) {
        return { project: parts[1], zone: parts[2], instanceName: parts.slice(3).join(':') }
      }
    }
    return { project: this.project, zone: this.zone, instanceName: externalId }
  }

  private buildRunnerMetadataItems(
    input: EnsureRunningVmInput,
    instanceName: string,
    includeFallbackStartupScript: boolean,
  ): Array<{ key: string; value: string }> {
    const items: Array<{ key: string; value: string }> = [
      { key: 'difflab-instance-name', value: instanceName },
      { key: 'difflab-org-slug', value: input.orgSlug },
      { key: 'difflab-workspace-key', value: input.workspaceKey },
      { key: 'difflab-user-id', value: input.userId },
      { key: 'difflab-mux-backend', value: input.muxBackend },
      { key: 'difflab-mux-session', value: input.muxSession },
      { key: 'difflab-mise-toml', value: input.mergedMiseToml },
      { key: 'difflab-idle-shutdown-minutes', value: String(this.idleShutdownMinutes) },
    ]
    if (includeFallbackStartupScript) {
      items.push({
        key: 'startup-script',
        value: renderGceStartupScript(instanceName, this.idleShutdownMinutes),
      })
    }
    if (input.fnoxToml !== null) {
      items.push({ key: 'difflab-fnox-toml', value: input.fnoxToml })
    }
    if (input.runnerToken) {
      items.push({ key: 'difflab-runner-token', value: input.runnerToken })
    }
    if (input.apiUrl) {
      items.push({ key: 'difflab-api-url', value: input.apiUrl })
    }
    if (input.wsUrl) {
      items.push({ key: 'difflab-ws-url', value: input.wsUrl })
    }
    return items
  }

  private renderProxyCommand(instanceName: string): string | undefined {
    if (!this.proxyCommandTemplate) return undefined
    return this.proxyCommandTemplate
      .replaceAll('{project}', this.project)
      .replaceAll('{zone}', this.zone)
      .replaceAll('{instance}', instanceName)
  }

  private async getAccessToken(): Promise<string> {
    if (this.staticAccessToken) return this.staticAccessToken
    const res = await this.fetchImpl(this.metadataTokenUrl, {
      headers: { 'Metadata-Flavor': 'Google' },
    })
    if (!res.ok) {
      throw new GceComputeApiError(
        `Failed to fetch GCP metadata access token (HTTP ${res.status})`,
        res.status,
      )
    }
    const payload = (await res.json()) as { access_token?: string }
    if (!payload.access_token) {
      throw new GceComputeApiError('GCP metadata server returned no access_token', 502)
    }
    return payload.access_token
  }

  private async getInstanceTemplate(
    templateRef: string,
    token: string,
  ): Promise<GceInstanceTemplateResource> {
    const url = resolveInstanceTemplateUrl(templateRef, this.computeBaseUrl, this.project)
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    })
    if (!res.ok) {
      const text = await res.text()
      throw new GceComputeApiError(
        `GCE getInstanceTemplate failed (HTTP ${res.status}): ${text}`,
        res.status,
      )
    }
    return (await res.json()) as GceInstanceTemplateResource
  }

  private async getInstance(
    instanceName: string,
    token: string,
    project: string = this.project,
    zone: string = this.zone,
  ): Promise<GceInstanceResource | null> {
    const url = `${this.computeBaseUrl}/projects/${encodeURIComponent(project)}/zones/${encodeURIComponent(zone)}/instances/${encodeURIComponent(instanceName)}`
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    })
    if (res.status === 404) return null
    if (!res.ok) {
      const text = await res.text()
      throw new GceComputeApiError(
        `GCE getInstance failed (HTTP ${res.status}): ${text}`,
        res.status,
      )
    }
    return (await res.json()) as GceInstanceResource
  }

  private async computeRequest(
    path: string,
    method: 'POST' | 'GET',
    token: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    const res = await this.fetchImpl(`${this.computeBaseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) {
      const text = await res.text()
      throw new GceComputeApiError(
        `GCE ${method} ${path} failed (HTTP ${res.status}): ${text}`,
        res.status,
      )
    }
    const text = await res.text()
    return text ? JSON.parse(text) : {}
  }

  private async waitForZoneOperation(
    operation: unknown,
    token: string,
    project: string = this.project,
    zone: string = this.zone,
  ): Promise<void> {
    if (!operation || typeof operation !== 'object') return
    let current = operation as GceZoneOperation
    assertZoneOperationSucceeded(current)
    const opName = typeof current.name === 'string' ? current.name.trim() : ''
    if (!opName || current.status?.toUpperCase() === 'DONE') return

    const deadline = Date.now() + this.operationWaitTimeoutMs
    const waitPath = `/projects/${encodeURIComponent(project)}/zones/${encodeURIComponent(zone)}/operations/${encodeURIComponent(opName)}/wait`
    while (current.status?.toUpperCase() !== 'DONE') {
      if (Date.now() > deadline) {
        throw new GceComputeApiError(
          `Timed out waiting for GCE zone operation ${opName} (last status=${current.status ?? 'unknown'})`,
          504,
        )
      }
      const next = await this.computeRequest(waitPath, 'POST', token)
      if (!next || typeof next !== 'object') return
      current = next as GceZoneOperation
      assertZoneOperationSucceeded(current)
    }
  }
}

// Helpers ---------------------------------------------------------------------
function assertZoneOperationSucceeded(op: GceZoneOperation): void {
  const errorEntries = op.error?.errors ?? []
  if (errorEntries.length === 0 && !op.httpErrorMessage) return
  const details =
    errorEntries
      .map((entry) =>
        entry.code && entry.message
          ? `${entry.code}: ${entry.message}`
          : (entry.message ?? entry.code ?? 'Unknown GCE operation error'),
      )
      .join('; ') || op.httpErrorMessage
  const label = op.operationType ?? op.name ?? 'unknown'
  throw new GceComputeApiError(
    `GCE zone operation ${label} failed: ${details}`,
    op.httpErrorStatusCode || 502,
  )
}
function mapGceStatus(status?: string): 'ready' | 'stopped' | 'missing' {
  switch (status?.toUpperCase()) {
    case 'RUNNING':
    case 'PROVISIONING':
    case 'STAGING':
      return 'ready'
    case 'STOPPING':
    case 'SUSPENDING':
    case 'SUSPENDED':
    case 'TERMINATED':
    case 'STOPPED':
      return 'stopped'
    default:
      return 'missing'
  }
}

function hasStartupScript(items: readonly { key: string; value: string }[]): boolean {
  return items.some(
    (item) =>
      (item.key === 'startup-script' || item.key === 'startup-script-url') &&
      item.value.trim().length > 0,
  )
}

function resolveInstanceTemplateUrl(
  templateRef: string,
  computeBaseUrl: string,
  defaultProject: string,
): string {
  const trimmed = templateRef.trim()
  const gceOriginMatch = /^https:\/\/(?:compute|www)\.googleapis\.com\/compute\/v1(\/.*)$/i.exec(
    trimmed,
  )
  if (gceOriginMatch?.[1]) {
    return `${computeBaseUrl}${gceOriginMatch[1]}`
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed
  }
  if (trimmed.startsWith('/projects/')) {
    return `${computeBaseUrl}${trimmed}`
  }
  if (trimmed.startsWith('projects/')) {
    return `${computeBaseUrl}/${trimmed}`
  }
  const normalized = trimmed.replace(/^\/+/, '')
  return `${computeBaseUrl}/projects/${encodeURIComponent(defaultProject)}/${normalized}`
}

function mergeMetadataItems(
  existing: Array<{ key: string; value: string }>,
  updates: Array<{ key: string; value: string }>,
): Array<{ key: string; value: string }> {
  const byKey = new Map<string, string>()
  for (const item of existing) byKey.set(item.key, item.value)
  for (const item of updates) byKey.set(item.key, item.value)
  return [...byKey.entries()].map(([key, value]) => ({ key, value }))
}

function extractInstanceIp(instance: GceInstanceResource): string | null {
  const iface = instance.networkInterfaces?.[0]
  return iface?.accessConfigs?.[0]?.natIP ?? iface?.networkIP ?? null
}

function normalizeGceName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 62)
  if (!cleaned || !/^[a-z]/.test(cleaned)) {
    return `difflab-${cleaned || 'vm'}`.slice(0, 62)
  }
  return cleaned
}

function normalizeGceLabel(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replaceAll(/[^a-z0-9_-]+/g, '-')
      .replaceAll(/^[^a-z]+/g, '')
      .slice(0, 63) || 'default'
  )
}

function renderGceStartupScript(instanceName: string, idleShutdownMinutes: number): string {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'META="http://metadata.google.internal/computeMetadata/v1/instance/attributes"',
    'get_meta() { curl -fsS -H "Metadata-Flavor: Google" "$META/$1" 2>/dev/null || true; }',
    'export DIFFLAB_WORKSTATION=1',
    `export DIFFLAB_INSTANCE_NAME="${instanceName}"`,
    'export DIFFLAB_RUNNER_TOKEN="$(get_meta difflab-runner-token)"',
    'export DIFFLAB_API_URL="$(get_meta difflab-api-url)"',
    'export DIFFLAB_WS_URL="$(get_meta difflab-ws-url)"',
    `export DIFFLAB_IDLE_SHUTDOWN_MINUTES="${idleShutdownMinutes}"`,
    'if command -v difflab >/dev/null 2>&1 && [[ -n "$DIFFLAB_RUNNER_TOKEN" && -n "$DIFFLAB_API_URL" ]]; then',
    '  nohup difflab sandbox up --env remote --url "$DIFFLAB_API_URL" >/var/log/difflab-runner.log 2>&1 &',
    'fi',
    '',
  ].join('\n')
}
