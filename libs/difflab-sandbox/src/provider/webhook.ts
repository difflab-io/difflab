import type { SandboxProviderKind } from 'difflab-db'
import { SandboxProviderUnavailableError } from '../errors.js'
import { buildMuxAttachCommand, sanitizeMuxSessionName } from '../workstation.js'
import {
  SANDBOX_PROVIDER_SIGNATURE_HEADER,
  signSandboxProviderPayload,
  type ProviderAcquireInput,
  type ProviderAcquireResult,
  type SandboxProvider,
} from './contract.js'

// Types -----------------------------------------------------------------------
/** Configuration options for `WebhookSandboxProvider`. */
export type WebhookSandboxProviderOptions = {
  readonly baseUrl: string
  readonly signingSecret: string
  readonly fetchImpl?: typeof fetch
}

// API -------------------------------------------------------------------------
/** External HTTP runner provider (`POST /acquire`, `GET /status/:id`, `POST /release`) signed with HMAC-SHA256. */
export class WebhookSandboxProvider implements SandboxProvider {
  readonly kind: SandboxProviderKind = 'webhook'
  private readonly baseUrl: string
  private readonly signingSecret: string
  private readonly fetchImpl: typeof fetch

  constructor(options: WebhookSandboxProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.signingSecret = options.signingSecret
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  /** Acquire or wake a remote sandbox via `POST /acquire`. */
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

  /** Query remote sandbox status via `GET /status/:externalId`. */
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

  /** Stop or release a remote sandbox via `POST /release`. */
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
      headers[SANDBOX_PROVIDER_SIGNATURE_HEADER] = signSandboxProviderPayload(
        body,
        this.signingSecret,
      )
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
