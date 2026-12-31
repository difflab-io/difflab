import { createAppLogger, type ILogLayer } from 'utils/logx'
import { compareSemver, isSemverCompatible } from 'utils/semver'
import {
  API_VERSION,
  getWebRuntime,
  RETIRING_API_VERSIONS,
  SUPPORTED_API_VERSIONS,
} from '../../runtime.js'
import type { ApiErrorResponse } from '../dtos/error.js'

// Constants -------------------------------------------------------------------
const UPGRADE_COMMAND = 'npm install -g @difflab/difflab-cli@latest'

// Types -----------------------------------------------------------------------
/** Client version bounds resolved from runtime configuration. */
export type ClientVersionBounds = {
  minClientVersion: string
  latestClientVersion: string
}

/** Retiring API version header metadata (RFC 8594). */
export type RetiringApiVersion = {
  deprecation: string
  sunset: string
}

/** Injectable configuration for `VersionService`. */
export type VersionServiceOptions = {
  currentApiVersion?: string
  supportedApiVersions?: readonly string[]
  retiringApiVersions?: Readonly<Record<string, RetiringApiVersion>>
  getClientBounds?: () => ClientVersionBounds
  logger?: ILogLayer
}

/** Incoming request headers relevant to API and client version negotiation. */
export type VersionHeadersInput = {
  apiVersion?: string
  clientVersion?: string
}

/** Result of negotiating request API and client versions. */
export type VersionNegotiationResult =
  | {
      ok: true
      apiVersion: string
      latestClientVersion: string
    }
  | {
      ok: false
      status: 426
      body: ApiErrorResponse
      apiVersion: string
      latestClientVersion: string
    }

/** Version metadata exposed by `GET /api/health`. */
export type VersionMetadata = {
  apiVersion: string
  supportedApiVersions: string[]
  minClientVersion: string
  latestClientVersion: string
}

// API -------------------------------------------------------------------------
/** Testable service for API/client version negotiation, upgrade responses, and response headers. */
export class VersionService {
  private readonly currentApiVersion: string
  private readonly supportedApiVersions: readonly string[]
  private readonly retiringApiVersions: Readonly<Record<string, RetiringApiVersion>>
  private readonly getClientBounds: () => ClientVersionBounds
  private readonly logger: ILogLayer

  constructor(options: VersionServiceOptions = {}) {
    this.currentApiVersion = options.currentApiVersion ?? API_VERSION
    this.supportedApiVersions = options.supportedApiVersions ?? SUPPORTED_API_VERSIONS
    this.retiringApiVersions = options.retiringApiVersions ?? RETIRING_API_VERSIONS
    this.getClientBounds =
      options.getClientBounds ??
      (() => {
        const runtime = getWebRuntime()
        return {
          minClientVersion: runtime.minClientVersion,
          latestClientVersion: runtime.latestClientVersion,
        }
      })
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'version'])
  }

  /** Validate incoming version headers and negotiate the effective API version. */
  negotiate(input: VersionHeadersInput): VersionNegotiationResult {
    const bounds = this.getClientBounds()
    let negotiatedApiVersion = this.currentApiVersion

    const requestedApiVersion = input.apiVersion?.trim()
    if (requestedApiVersion) {
      const matched = this.supportedApiVersions.find((supported) =>
        isSemverCompatible(requestedApiVersion, supported),
      )
      if (!matched) {
        const message = `Unsupported API version: ${requestedApiVersion}`
        this.logger
          .withMetadata({
            requested_api_version: requestedApiVersion,
            supported_api_versions: [...this.supportedApiVersions],
          })
          .debug('api.version.rejected')
        return this.upgradeRequiredResult(message, bounds)
      }
      negotiatedApiVersion = requestedApiVersion
    }

    const clientVersion = input.clientVersion?.trim()
    if (clientVersion && compareSemver(clientVersion, bounds.minClientVersion) < 0) {
      const message = `Client version ${clientVersion} is below minimum supported ${bounds.minClientVersion}`
      this.logger
        .withMetadata({
          client_version: clientVersion,
          min_client_version: bounds.minClientVersion,
        })
        .debug('api.version.client_outdated')
      return this.upgradeRequiredResult(message, bounds)
    }

    this.logger
      .withMetadata({
        api_version: negotiatedApiVersion,
        client_version: clientVersion ?? null,
      })
      .debug('api.version.negotiated')

    return {
      ok: true,
      apiVersion: negotiatedApiVersion,
      latestClientVersion: bounds.latestClientVersion,
    }
  }

  /** Attach negotiated API version, latest client version, and optional retirement headers. */
  attachHeaders(response: Response, apiVersion = this.currentApiVersion): void {
    const bounds = this.getClientBounds()
    response.headers.set('x-difflab-api-version', apiVersion)
    response.headers.set('x-difflab-latest-client-version', bounds.latestClientVersion)
    const retiringKey = Object.keys(this.retiringApiVersions).find((candidate) =>
      isSemverCompatible(apiVersion, candidate),
    )
    const retiring = retiringKey ? this.retiringApiVersions[retiringKey] : undefined
    if (retiring) {
      response.headers.set('deprecation', retiring.deprecation)
      response.headers.set('sunset', retiring.sunset)
    }
  }

  /** Return current API and client version metadata for health responses. */
  getMetadata(): VersionMetadata {
    const bounds = this.getClientBounds()
    return {
      apiVersion: this.currentApiVersion,
      supportedApiVersions: [...this.supportedApiVersions],
      minClientVersion: bounds.minClientVersion,
      latestClientVersion: bounds.latestClientVersion,
    }
  }

  private upgradeRequiredResult(
    message: string,
    bounds: ClientVersionBounds,
  ): Extract<VersionNegotiationResult, { ok: false }> {
    return {
      ok: false,
      status: 426,
      apiVersion: this.currentApiVersion,
      latestClientVersion: bounds.latestClientVersion,
      body: {
        error: {
          code: 'upgrade_required',
          message,
          minClientVersion: bounds.minClientVersion,
          supportedApiVersions: [...this.supportedApiVersions],
          latestClientVersion: bounds.latestClientVersion,
          upgradeCommand: UPGRADE_COMMAND,
        },
      },
    }
  }
}
