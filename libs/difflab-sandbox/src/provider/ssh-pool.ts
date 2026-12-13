import { createHash } from 'node:crypto'
import type { SandboxProviderKind } from 'difflab-db'
import { SandboxProviderUnavailableError } from '../errors.js'
import type { ProviderAcquireInput, ProviderAcquireResult, SandboxProvider } from './contract.js'

// Types -----------------------------------------------------------------------
/** Configuration options for `SshPoolSandboxProvider`. */
export type SshPoolSandboxProviderOptions = {
  readonly hosts: readonly string[]
  readonly user?: string
  readonly port?: number
  readonly hostPublicKey?: string
}

// API -------------------------------------------------------------------------
/** Connect-only provider selecting deterministically from pre-provisioned SSH / Tailscale hosts. */
export class SshPoolSandboxProvider implements SandboxProvider {
  readonly kind: SandboxProviderKind = 'ssh-pool'
  private readonly hosts: readonly string[]
  private readonly user: string
  private readonly port: number
  private readonly hostPublicKey: string

  constructor(options: SshPoolSandboxProviderOptions) {
    this.hosts = options.hosts
    this.user = options.user ?? 'openbase'
    this.port = options.port ?? 22
    this.hostPublicKey = options.hostPublicKey ?? ''
  }

  /** Deterministically map `(orgId, userId)` to one of the configured SSH hosts. */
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

  /** Return `ready` when the host remains in the configured pool, otherwise `missing`. */
  async status(externalId: string): Promise<'ready' | 'stopped' | 'missing'> {
    const host = externalId.replace(/^ssh-pool:/, '')
    return this.hosts.includes(host) ? 'ready' : 'missing'
  }

  /** No-op release for externally managed SSH hosts. */
  async release(): Promise<void> {
    // Pre-provisioned hosts are managed outside Difflab.
  }
}
