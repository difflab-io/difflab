import { createHash } from 'node:crypto'
import { defineSandboxProvider, type ProviderAcquireResult } from '../core/provider.js'
import { SandboxProviderUnavailableError } from '../errors.js'

// Types -----------------------------------------------------------------------
/** Configuration options for `sshPoolSandboxProvider`. */
export type SshPoolSandboxProviderOptions = {
  readonly hosts: readonly string[]
  readonly user?: string
  readonly port?: number
  readonly hostPublicKey?: string
}

// API -------------------------------------------------------------------------
/** Connect-only provider selecting deterministically from pre-provisioned SSH / Tailscale hosts. */
export const sshPoolSandboxProvider = defineSandboxProvider<SshPoolSandboxProviderOptions>({
  kind: 'ssh-pool',
  create(options) {
    const hosts = options.hosts
    const user = options.user ?? 'openbase'
    const port = options.port ?? 22
    const hostPublicKey = options.hostPublicKey ?? ''

    return {
      async acquire(input): Promise<ProviderAcquireResult> {
        if (hosts.length === 0) {
          throw new SandboxProviderUnavailableError(
            'No hosts configured in ssh-pool sandbox provider',
          )
        }
        const digest = createHash('sha256').update(`${input.orgId}:${input.userId}`).digest()
        const idx = digest.readUInt32BE(0) % hosts.length
        const host = hosts[idx]!
        return {
          externalId: `ssh-pool:${host}`,
          instanceName: input.instanceName,
          sshHost: host,
          sshPort: port,
          sshUser: user,
          hostPublicKey,
          status: 'ready',
        }
      },

      async status(externalId): Promise<'ready' | 'stopped' | 'missing'> {
        const host = externalId.replace(/^ssh-pool:/, '')
        return hosts.includes(host) ? 'ready' : 'missing'
      },

      async release(): Promise<void> {
        // Pre-provisioned hosts are managed outside Difflab.
      },
    }
  },
})
