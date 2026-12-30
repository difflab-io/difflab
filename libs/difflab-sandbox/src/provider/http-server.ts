import { createLibLogger } from 'utils/logx'
import {
  SANDBOX_PROVIDER_SIGNATURE_HEADER,
  providerAcquireInputSchema,
  providerReleaseInputSchema,
  verifySandboxProviderSignature,
  type SandboxProvider,
} from './contract.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'sandbox'])

// Types -----------------------------------------------------------------------
/** Options for `createSandboxProviderHandler`. */
export type CreateSandboxProviderHandlerOptions = {
  readonly provider: SandboxProvider
  readonly signingSecret: string
}

// API -------------------------------------------------------------------------
/**
 * Build a Web-standard HTTP fetch handler implementing the Difflab webhook sandbox provider API:
 * `GET /healthz`, `POST /acquire`, `GET /status/:externalId`, and `POST /release` with constant-time HMAC-SHA256 verification.
 */
export function createSandboxProviderHandler(
  options: CreateSandboxProviderHandlerOptions,
): (request: Request) => Promise<Response> {
  const { provider, signingSecret } = options

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const pathname = url.pathname.replace(/\/+$/, '') || '/'

    if (request.method === 'GET' && pathname === '/healthz') {
      return jsonResponse({ ok: true, provider: provider.kind }, 200)
    }

    const rawBody = request.method === 'GET' ? '' : await request.text()
    const signature = request.headers.get(SANDBOX_PROVIDER_SIGNATURE_HEADER)
    if (!verifySandboxProviderSignature(rawBody, signature, signingSecret)) {
      logger.warn('Rejected sandbox provider request with invalid HMAC signature', {
        method: request.method,
        pathname,
      })
      return jsonResponse({ error: 'Invalid x-difflab-signature' }, 401)
    }

    try {
      if (request.method === 'POST' && pathname === '/acquire') {
        const parsedJson = parseJson(rawBody)
        if (!parsedJson.ok) {
          return jsonResponse({ error: parsedJson.error }, 400)
        }
        const parsed = providerAcquireInputSchema.safeParse(parsedJson.value)
        if (!parsed.success) {
          return jsonResponse(
            { error: 'Invalid acquire payload', details: parsed.error.issues },
            400,
          )
        }
        const result = await provider.acquire(parsed.data)
        return jsonResponse(result, 200)
      }

      if (request.method === 'GET' && pathname.startsWith('/status/')) {
        const externalId = decodeURIComponent(pathname.slice('/status/'.length))
        if (!externalId) {
          return jsonResponse({ error: 'Missing externalId' }, 400)
        }
        const status = await provider.status(externalId)
        return jsonResponse({ status }, 200)
      }

      if (request.method === 'POST' && pathname === '/release') {
        const parsedJson = parseJson(rawBody)
        if (!parsedJson.ok) {
          return jsonResponse({ error: parsedJson.error }, 400)
        }
        const parsed = providerReleaseInputSchema.safeParse(parsedJson.value)
        if (!parsed.success) {
          return jsonResponse(
            { error: 'Invalid release payload', details: parsed.error.issues },
            400,
          )
        }
        await provider.release(parsed.data.externalId)
        return jsonResponse({ ok: true }, 200)
      }

      return jsonResponse({ error: 'Not found' }, 404)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error('Sandbox provider handler error', {
        method: request.method,
        pathname,
        error: message,
      })
      return jsonResponse({ error: message }, 502)
    }
  }
}

// Helpers ---------------------------------------------------------------------
function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(raw || '{}') }
  } catch {
    return { ok: false, error: 'Malformed JSON body' }
  }
}
