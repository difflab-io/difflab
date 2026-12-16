import createClient, { type Client, type Middleware } from 'openapi-fetch'
import {
  DifflabApiError,
  DifflabClientConfigError,
  DifflabUpgradeRequiredError,
  type ApiErrorCode,
  type ApiErrorPayload,
} from './errors.js'
import type { paths } from './gen/openapi.d.js'

// Constants -------------------------------------------------------------------
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/** Header names negotiated between `difflab-client-ts` and `apps/difflab-web /api/*`. */
export const API_HEADERS = {
  apiVersion: 'x-difflab-api-version',
  clientVersion: 'x-difflab-client-version',
  latestClientVersion: 'x-difflab-latest-client-version',
  organization: 'x-difflab-org',
  workspace: 'x-difflab-workspace',
  deprecation: 'deprecation',
  sunset: 'sunset',
} as const

/** Default header-negotiated semver API contract version sent by this client. */
export const ACTIVE_API_VERSION = '0.18.0'

// Types -----------------------------------------------------------------------
/** Connection target for a local loopback or authenticated remote Difflab `/api/*` endpoint. */
export type DifflabClientTarget =
  | { mode: 'local'; apiUrl: string; clientVersion?: string }
  | {
      mode: 'remote'
      apiUrl: string
      token?: string
      organizationId?: string
      /** @deprecated Use `organizationId` (removed in DIFF-333). */
      workspaceId?: string
      clientVersion?: string
    }

/** Minimal Fetch signature accepted by `openapi-fetch` without Bun-specific `preconnect`. */
export type FetchLike = (input: Request) => Promise<Response>

/** Optional HTTP transport overrides for `createDifflabClient`. */
export type DifflabTransportOptions = {
  fetch?: FetchLike
  timeoutMs?: number
  apiVersion?: string
  onNotice?: (message: string) => void
}

/** Thin typed OpenAPI fetch client exposing `raw` (`openapi-fetch`) and `unwrap`. */
export type DifflabClient = {
  readonly raw: Client<paths>
  unwrap: typeof unwrapApiResponse
}

// API -------------------------------------------------------------------------
/** Create a thin typed OpenAPI HTTP JSON client bound to `target` with auth, version, and notice middleware. */
export function createDifflabClient(
  target: DifflabClientTarget,
  transportOptions?: DifflabTransportOptions,
): DifflabClient {
  assertValidTarget(target)
  const apiVersion = transportOptions?.apiVersion ?? ACTIVE_API_VERSION
  const onNotice =
    transportOptions?.onNotice ?? ((message: string) => process.stderr.write(`${message}\n`))
  let updateNoticeEmitted = false
  let deprecationNoticeEmitted = false

  const baseFetch: FetchLike =
    transportOptions?.fetch ?? ((input: Request) => globalThis.fetch(input))
  const timeoutMs = transportOptions?.timeoutMs
  const wrappedFetch: FetchLike = (input) => {
    if (timeoutMs === undefined) {
      return baseFetch(input)
    }
    return baseFetch(new Request(input, { signal: AbortSignal.timeout(timeoutMs) }))
  }

  const raw = createClient<paths>({
    baseUrl: target.apiUrl.replace(/\/+$/, ''),
    fetch: wrappedFetch,
  })

  const middleware: Middleware = {
    onRequest({ request }) {
      if (!request.headers.has(API_HEADERS.apiVersion)) {
        request.headers.set(API_HEADERS.apiVersion, apiVersion)
      }
      if (target.clientVersion && !request.headers.has(API_HEADERS.clientVersion)) {
        request.headers.set(API_HEADERS.clientVersion, target.clientVersion)
      }
      if (target.mode === 'remote') {
        const token = target.token?.trim()
        const organizationId = target.organizationId?.trim() || target.workspaceId?.trim()
        if (token && !request.headers.has('authorization')) {
          request.headers.set('authorization', `Bearer ${token}`)
        }
        if (organizationId && !request.headers.has(API_HEADERS.organization)) {
          request.headers.set(API_HEADERS.organization, organizationId)
        }
        const bypassHeader =
          typeof process !== 'undefined'
            ? process.env?.DIFFLAB_E2E_BYPASS_HEADER?.trim()
            : undefined
        const bypassValue =
          typeof process !== 'undefined' ? process.env?.DIFFLAB_E2E_BYPASS_VALUE?.trim() : undefined
        if (bypassHeader && bypassValue && !request.headers.has(bypassHeader)) {
          request.headers.set(bypassHeader, bypassValue)
        }
      }
      return request
    },
    onResponse({ response }) {
      const latest = response.headers.get(API_HEADERS.latestClientVersion)?.trim()
      if (
        !updateNoticeEmitted &&
        latest &&
        target.clientVersion &&
        compareSemver(latest, target.clientVersion) > 0
      ) {
        updateNoticeEmitted = true
        onNotice(
          `A newer Difflab CLI version (${latest}) is available (current: ${target.clientVersion}). Upgrade with: npm install -g @difflab/difflab-cli@latest`,
        )
      }
      const deprecation = response.headers.get(API_HEADERS.deprecation)?.trim()
      const sunset = response.headers.get(API_HEADERS.sunset)?.trim()
      if (!deprecationNoticeEmitted && (deprecation || sunset)) {
        deprecationNoticeEmitted = true
        const sunsetNote = sunset ? ` (sunset: ${sunset})` : ''
        onNotice(
          `Difflab API version ${apiVersion} is deprecated${sunsetNote}. Please upgrade your CLI.`,
        )
      }
      return response
    },
  }

  raw.use(middleware)

  return {
    raw,
    unwrap: unwrapApiResponse,
  }
}

/** Unwrap an `openapi-fetch` result, throwing `DifflabUpgradeRequiredError` on `426` or `DifflabApiError` on failure. */
export function unwrapApiResponse<TData>(result: {
  data?: TData
  error?: unknown
  response: Response
}): TData {
  if (result.response.ok && result.data !== undefined) {
    return result.data
  }
  const status = result.response.status
  const parsed = extractErrorPayload(result.error)
  const message =
    parsed?.message || result.response.statusText || `Difflab API request failed (${status})`

  if (status === 426) {
    throw new DifflabUpgradeRequiredError(message, {
      minClientVersion: parsed?.minClientVersion ?? '0.0.0',
      supportedApiVersions: parsed?.supportedApiVersions ?? [],
      latestClientVersion: parsed?.latestClientVersion,
      upgradeCommand: parsed?.upgradeCommand,
    })
  }

  const code: ApiErrorCode = parsed?.code ?? defaultCodeForStatus(status)
  throw new DifflabApiError(status, code, message)
}

// Helpers ---------------------------------------------------------------------
function assertValidTarget(target: DifflabClientTarget): void {
  let parsed: URL
  try {
    parsed = new URL(target.apiUrl)
  } catch (error) {
    throw new DifflabClientConfigError(`Invalid Difflab API URL: ${target.apiUrl}`, {
      cause: error,
    })
  }
  if (target.mode === 'local' && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new DifflabClientConfigError(
      `Local Difflab API target must point to loopback, got: ${target.apiUrl}`,
    )
  }
}

function extractErrorPayload(error: unknown): ApiErrorPayload['error'] | null {
  if (!error || typeof error !== 'object') return null
  if ('error' in error && error.error && typeof error.error === 'object') {
    return error.error as ApiErrorPayload['error']
  }
  return null
}

function defaultCodeForStatus(status: number): ApiErrorCode {
  if (status === 400) return 'invalid_argument'
  if (status === 401) return 'unauthenticated'
  if (status === 404) return 'not_found'
  if (status === 409) return 'already_exists'
  if (status === 426) return 'upgrade_required'
  return 'internal'
}

function compareSemver(a: string, b: string): number {
  const partsA = a
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const partsB = b
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}
