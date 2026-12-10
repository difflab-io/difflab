import { execFile } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import type { MuxBackend, SandboxProviderKind } from 'difflab-db'
import { buildMuxAttachCommand, sanitizeMuxSessionName } from './workstation.js'

// Types -----------------------------------------------------------------------
/** Compute-layer input sent to a `SandboxProvider` when acquiring a persistent user workstation. */
export type ProviderAcquireInput = {
  readonly orgId: string
  readonly orgSlug: string
  readonly workspaceKey: string
  readonly userId: string
  readonly instanceName: string
  readonly mergedMiseToml: string
  readonly fnoxToml: string | null
  readonly muxBackend: MuxBackend
  readonly muxSession: string
  readonly flowRunId?: string
  readonly needsBootstrap?: boolean
}

/** Compute-layer coordinates returned by a `SandboxProvider` prior to SSH User CA signing. */
export type ProviderAcquireResult = {
  readonly externalId: string
  readonly instanceName: string
  readonly sshHost: string
  readonly sshPort: number
  readonly sshUser: string
  readonly hostPublicKey: string
  readonly proxyCommand?: string
  readonly status: 'ready' | 'bootstrapping'
}

/** Declarative remote compute provider contract (zero-fork across `ssh-pool`, `webhook`, `script`, and `gce`). */
export interface SandboxProvider {
  readonly kind: SandboxProviderKind
  acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult>
  status(externalId: string): Promise<'ready' | 'stopped' | 'missing'>
  release(externalId: string): Promise<void>
}

/** Error thrown when a configured `SandboxProvider` cannot reach or provision a sandbox host. */
export class SandboxProviderUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxProviderUnavailableError'
  }
}

// API -------------------------------------------------------------------------
/** Create a `SandboxProvider` from deployment environment variables (`DIFFLAB_SANDBOX_*`). */
export function createSandboxProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SandboxProvider | null {
  const kind = env.DIFFLAB_SANDBOX_PROVIDER?.trim()
  if (!kind) return null
  if (kind === 'ssh-pool') {
    const hosts = (env.DIFFLAB_SANDBOX_SSH_POOL_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean)
    return new SshPoolSandboxProvider({
      hosts,
      user: env.DIFFLAB_SANDBOX_SSH_POOL_USER?.trim() || 'openbase',
      port: Number(env.DIFFLAB_SANDBOX_SSH_POOL_PORT || 22),
      hostPublicKey: env.DIFFLAB_SANDBOX_SSH_POOL_HOST_PUBLIC_KEY?.trim() || '',
    })
  }
  if (kind === 'webhook') {
    const url = env.DIFFLAB_SANDBOX_WEBHOOK_URL?.trim()
    const secret = env.DIFFLAB_SANDBOX_WEBHOOK_SECRET?.trim() ?? ''
    if (!url) {
      throw new SandboxProviderUnavailableError(
        'DIFFLAB_SANDBOX_WEBHOOK_URL is required when DIFFLAB_SANDBOX_PROVIDER=webhook',
      )
    }
    return new WebhookSandboxProvider({ baseUrl: url, signingSecret: secret })
  }
  if (kind === 'script') {
    const command = env.DIFFLAB_SANDBOX_SCRIPT_COMMAND?.trim()
    if (!command) {
      throw new SandboxProviderUnavailableError(
        'DIFFLAB_SANDBOX_SCRIPT_COMMAND is required when DIFFLAB_SANDBOX_PROVIDER=script',
      )
    }
    return new ScriptSandboxProvider({ command })
  }
  throw new SandboxProviderUnavailableError(`Unsupported DIFFLAB_SANDBOX_PROVIDER: ${kind}`)
}

/** Connect-only provider selecting deterministically from pre-provisioned SSH / Tailscale hosts. */
export class SshPoolSandboxProvider implements SandboxProvider {
  readonly kind: SandboxProviderKind = 'ssh-pool'
  private readonly hosts: readonly string[]
  private readonly user: string
  private readonly port: number
  private readonly hostPublicKey: string

  constructor(options: {
    hosts: readonly string[]
    user?: string
    port?: number
    hostPublicKey?: string
  }) {
    this.hosts = options.hosts
    this.user = options.user ?? 'openbase'
    this.port = options.port ?? 22
    this.hostPublicKey = options.hostPublicKey ?? ''
  }

  async acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult> {
    if (this.hosts.length === 0) {
      throw new SandboxProviderUnavailableError('No hosts configured in ssh-pool sandbox provider')
    }
    const digest = createHash('sha256').update(`${input.orgId}:${input.userId}`).digest()
    const idx = digest.readUInt32BE(0) % this.hosts.length
    const host = this.hosts[idx]!
    return {
      externalId: `ssh-pool:${host}`,
      instanceName: input.instanceName,
      sshHost: host,
      sshPort: this.port,
      sshUser: this.user,
      hostPublicKey: this.hostPublicKey,
      status: 'ready',
    }
  }

  async status(externalId: string): Promise<'ready' | 'stopped' | 'missing'> {
    const host = externalId.replace(/^ssh-pool:/, '')
    return this.hosts.includes(host) ? 'ready' : 'missing'
  }

  async release(): Promise<void> {
    // Pre-provisioned hosts are managed outside Difflab.
  }
}

/** External HTTP runner provider (`POST /acquire`, `GET /status/:id`, `POST /release`) signed with HMAC-SHA256. */
export class WebhookSandboxProvider implements SandboxProvider {
  readonly kind: SandboxProviderKind = 'webhook'
  private readonly baseUrl: string
  private readonly signingSecret: string
  private readonly fetchImpl: typeof fetch

  constructor(options: { baseUrl: string; signingSecret: string; fetchImpl?: typeof fetch }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.signingSecret = options.signingSecret
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult> {
    const body = JSON.stringify({
      ...input,
      muxSession: sanitizeMuxSessionName(input.muxSession),
      attachCommand: buildMuxAttachCommand(input.muxBackend, input.muxSession),
    })
    const response = await this.signedFetch('/acquire', 'POST', body)
    if (!response.ok) {
      throw new SandboxProviderUnavailableError(
        `Webhook sandbox provider /acquire failed with HTTP ${response.status}`,
      )
    }
    return (await response.json()) as ProviderAcquireResult
  }

  async status(externalId: string): Promise<'ready' | 'stopped' | 'missing'> {
    const response = await this.signedFetch(`/status/${encodeURIComponent(externalId)}`, 'GET', '')
    if (!response.ok) {
      throw new SandboxProviderUnavailableError(
        `Webhook sandbox provider /status failed with HTTP ${response.status}`,
      )
    }
    const payload = (await response.json()) as { status: 'ready' | 'stopped' | 'missing' }
    return payload.status
  }

  async release(externalId: string): Promise<void> {
    const response = await this.signedFetch('/release', 'POST', JSON.stringify({ externalId }))
    if (!response.ok) {
      throw new SandboxProviderUnavailableError(
        `Webhook sandbox provider /release failed with HTTP ${response.status}`,
      )
    }
  }

  private async signedFetch(path: string, method: string, body: string): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.signingSecret) {
      const sig = createHmac('sha256', this.signingSecret).update(body).digest('hex')
      headers['x-difflab-signature'] = `sha256=${sig}`
    }
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: method === 'GET' ? undefined : body,
      })
    } catch (error) {
      throw new SandboxProviderUnavailableError(
        `Webhook sandbox provider request failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }
}

/** Local CLI script hook provider reading JSON actions on stdin and returning JSON on stdout. */
export class ScriptSandboxProvider implements SandboxProvider {
  readonly kind: SandboxProviderKind = 'script'
  private readonly command: string

  constructor(options: { command: string }) {
    this.command = options.command
  }

  async acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult> {
    return (await this.runHook({ action: 'acquire', ...input })) as ProviderAcquireResult
  }

  async status(externalId: string): Promise<'ready' | 'stopped' | 'missing'> {
    const res = (await this.runHook({ action: 'status', externalId })) as {
      status: 'ready' | 'stopped' | 'missing'
    }
    return res.status
  }

  async release(externalId: string): Promise<void> {
    await this.runHook({ action: 'release', externalId })
  }

  private runHook(payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const child = execFile(this.command, [], { timeout: 60_000 }, (error, stdout, stderr) => {
        if (error) {
          reject(
            new SandboxProviderUnavailableError(
              `Sandbox script hook failed: ${stderr.trim() || error.message}`,
              { cause: error },
            ),
          )
          return
        }
        try {
          resolve(JSON.parse(stdout))
        } catch (parseErr) {
          reject(
            new SandboxProviderUnavailableError('Sandbox script hook returned invalid JSON', {
              cause: parseErr,
            }),
          )
        }
      })
      child.stdin?.end(JSON.stringify(payload))
    })
  }
}
