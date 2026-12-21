import {
  defineSandboxProvider,
  SANDBOX_PROVIDER_SIGNATURE_HEADER,
  signSandboxProviderPayload,
  type ProviderAcquireResult,
} from '../core/provider.js'
import { SandboxProviderUnavailableError } from '../errors.js'
import { buildMuxAttachCommand } from '../workstation.js'

// Types -----------------------------------------------------------------------
/** Configuration options for `webhookSandboxProvider`. */
export type WebhookSandboxProviderOptions = {
  readonly baseUrl: string
  readonly signingSecret: string
  readonly fetchImpl?: typeof fetch
}

// API -------------------------------------------------------------------------
/** External HTTP runner provider (`POST /acquire`, `GET /status/:id`, `POST /release`) signed with HMAC-SHA256. */
export const webhookSandboxProvider = defineSandboxProvider<WebhookSandboxProviderOptions>({
  kind: 'webhook',
  create(options) {
    const baseUrl = options.baseUrl.replace(/\/+$/, '')
    const signingSecret = options.signingSecret
    const fetchImpl = options.fetchImpl ?? fetch

    const signedFetch = async (path: string, method: string, body: string): Promise<Response> => {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (signingSecret) {
        headers[SANDBOX_PROVIDER_SIGNATURE_HEADER] = signSandboxProviderPayload(body, signingSecret)
      }
      try {
        return await fetchImpl(`${baseUrl}${path}`, {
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

    return {
      async acquire(input): Promise<ProviderAcquireResult> {
        const body = JSON.stringify({
          ...input,
          attachCommand: buildMuxAttachCommand(input.muxBackend, input.muxSession),
        })
        const response = await signedFetch('/acquire', 'POST', body)
        if (!response.ok) {
          throw new SandboxProviderUnavailableError(
            `Webhook sandbox provider /acquire failed with HTTP ${response.status}`,
          )
        }
        return (await response.json()) as ProviderAcquireResult
      },

      async status(externalId): Promise<'ready' | 'stopped' | 'missing'> {
        const response = await signedFetch(`/status/${encodeURIComponent(externalId)}`, 'GET', '')
        if (!response.ok) {
          throw new SandboxProviderUnavailableError(
            `Webhook sandbox provider /status failed with HTTP ${response.status}`,
          )
        }
        const payload = (await response.json()) as { status: 'ready' | 'stopped' | 'missing' }
        return payload.status
      },

      async release(externalId): Promise<void> {
        const response = await signedFetch('/release', 'POST', JSON.stringify({ externalId }))
        if (!response.ok) {
          throw new SandboxProviderUnavailableError(
            `Webhook sandbox provider /release failed with HTTP ${response.status}`,
          )
        }
      },
    }
  },
})
