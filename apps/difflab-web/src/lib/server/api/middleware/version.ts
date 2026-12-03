import type { Context, Next } from 'hono'
import { compareSemver } from 'utils/semver'
import {
  API_VERSION,
  getWebRuntime,
  RETIRING_API_VERSIONS,
  SUPPORTED_API_VERSIONS,
} from '../../runtime.js'
import type { ApiErrorResponse } from '../dtos/error.js'
import type { ApiEnv } from '../types.js'

// API -------------------------------------------------------------------------
/** Validate `x-difflab-api-version` and `x-difflab-client-version`, attaching response version headers. */
export async function versionMiddleware(c: Context<ApiEnv>, next: Next): Promise<Response | void> {
  const runtime = getWebRuntime()
  let negotiatedApiVersion = API_VERSION

  const requestedApiVersion = c.req.header('x-difflab-api-version')?.trim()
  if (requestedApiVersion) {
    if (!(SUPPORTED_API_VERSIONS as readonly string[]).includes(requestedApiVersion)) {
      return upgradeRequiredResponse(
        `Unsupported API version: ${requestedApiVersion}`,
        runtime.minClientVersion,
        runtime.latestClientVersion,
      )
    }
    negotiatedApiVersion = requestedApiVersion
  }

  const clientVersion = c.req.header('x-difflab-client-version')?.trim()
  if (clientVersion && compareSemver(clientVersion, runtime.minClientVersion) < 0) {
    return upgradeRequiredResponse(
      `Client version ${clientVersion} is below minimum supported ${runtime.minClientVersion}`,
      runtime.minClientVersion,
      runtime.latestClientVersion,
    )
  }

  c.set('apiVersion', negotiatedApiVersion)
  await next()
  attachVersionHeaders(c.res, negotiatedApiVersion, runtime.latestClientVersion)
}

/** Attach API version, latest client version, and optional deprecation/sunset headers to `response`. */
export function attachVersionHeaders(
  response: Response,
  apiVersion: string,
  latestClientVersion: string,
): void {
  response.headers.set('x-difflab-api-version', apiVersion)
  response.headers.set('x-difflab-latest-client-version', latestClientVersion)
  const retiring = RETIRING_API_VERSIONS[apiVersion]
  if (retiring) {
    response.headers.set('deprecation', retiring.deprecation)
    response.headers.set('sunset', retiring.sunset)
  }
}

// Helpers ---------------------------------------------------------------------
function upgradeRequiredResponse(
  message: string,
  minClientVersion: string,
  latestClientVersion: string,
): Response {
  const body: ApiErrorResponse = {
    error: {
      code: 'upgrade_required',
      message,
      minClientVersion,
      supportedApiVersions: [...SUPPORTED_API_VERSIONS],
      latestClientVersion,
      upgradeCommand: 'npm install -g @difflab/difflab-cli@latest',
    },
  }
  const response = Response.json(body, { status: 426 })
  attachVersionHeaders(response, API_VERSION, latestClientVersion)
  return response
}
