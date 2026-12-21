import { SandboxProviderUnavailableError } from '../errors.js'
import type { SandboxProvider } from './contract.js'
import { scriptSandboxProvider } from './script.js'
import { sshPoolSandboxProvider } from './ssh-pool.js'
import { webhookSandboxProvider } from './webhook.js'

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
    return sshPoolSandboxProvider({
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
    return webhookSandboxProvider({ baseUrl: url, signingSecret: secret })
  }
  if (kind === 'script') {
    const command = env.DIFFLAB_SANDBOX_SCRIPT_COMMAND?.trim()
    if (!command) {
      throw new SandboxProviderUnavailableError(
        'DIFFLAB_SANDBOX_SCRIPT_COMMAND is required when DIFFLAB_SANDBOX_PROVIDER=script',
      )
    }
    return scriptSandboxProvider({ command })
  }
  throw new SandboxProviderUnavailableError(`Unsupported DIFFLAB_SANDBOX_PROVIDER: ${kind}`)
}
