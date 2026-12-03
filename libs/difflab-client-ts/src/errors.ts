import type { operations } from './gen/openapi.d.js'

// Types -----------------------------------------------------------------------
/** Structured API error payload returned on `4xx` and `5xx` responses. */
export type ApiErrorPayload =
  operations['listProjects']['responses'][400]['content']['application/json']

/** Semantic error code returned by Difflab `/api/*` endpoints. */
export type ApiErrorCode = ApiErrorPayload['error']['code']

/** Base exception for client-side and API errors in `difflab-client-ts`. */
export class DifflabClientError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DifflabClientError'
  }
}

/** Error thrown when a client target URL or mode configuration is invalid before any request is sent. */
export class DifflabClientConfigError extends DifflabClientError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DifflabClientConfigError'
  }
}

/** Error thrown when a Difflab `/api/*` endpoint returns a non-2xx HTTP response. */
export class DifflabApiError extends DifflabClientError {
  readonly status: number
  readonly code: ApiErrorCode

  constructor(status: number, code: ApiErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DifflabApiError'
    this.status = status
    this.code = code
  }
}

/** Error thrown when the server rejects an unsupported API version or outdated CLI with HTTP `426`. */
export class DifflabUpgradeRequiredError extends DifflabApiError {
  readonly minClientVersion: string
  readonly supportedApiVersions: string[]
  readonly latestClientVersion?: string
  readonly upgradeCommand?: string

  constructor(
    message: string,
    details: {
      minClientVersion: string
      supportedApiVersions: string[]
      latestClientVersion?: string
      upgradeCommand?: string
    },
    options?: ErrorOptions,
  ) {
    super(426, 'upgrade_required', message, options)
    this.name = 'DifflabUpgradeRequiredError'
    this.minClientVersion = details.minClientVersion
    this.supportedApiVersions = details.supportedApiVersions
    this.latestClientVersion = details.latestClientVersion
    this.upgradeCommand = details.upgradeCommand
  }
}

// API -------------------------------------------------------------------------
/** Narrow `error` to a `DifflabApiError`, optionally matching a specific `code`. */
export function isDifflabApiError(error: unknown, code?: ApiErrorCode): error is DifflabApiError {
  if (!(error instanceof DifflabApiError)) return false
  return code === undefined || error.code === code
}
