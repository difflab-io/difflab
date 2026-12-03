// API -------------------------------------------------------------------------
export {
  ACTIVE_API_VERSION,
  API_HEADERS,
  createDifflabClient,
  unwrapApiResponse,
  type DifflabClient,
  type DifflabClientTarget,
  type DifflabTransportOptions,
} from './client.js'
export {
  DifflabApiError,
  DifflabClientConfigError,
  DifflabClientError,
  DifflabUpgradeRequiredError,
  isDifflabApiError,
  type ApiErrorCode,
  type ApiErrorPayload,
} from './errors.js'
export type { components, operations, paths } from './gen/openapi.d.js'
export type Project =
  import('./gen/openapi.d.js').operations['getProject']['responses'][200]['content']['application/json']['project']
export type Repository =
  import('./gen/openapi.d.js').operations['linkRepository']['responses'][200]['content']['application/json']['repository']
