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
  type ApiErrorCode,
  type ApiErrorPayload,
} from './errors.js'
export type { components, operations, paths } from './gen/openapi.d.js'
export type Organization =
  import('./gen/openapi.d.js').operations['getOrganization']['responses'][200]['content']['application/json']['organization']
export type Team =
  import('./gen/openapi.d.js').operations['createTeam']['responses'][201]['content']['application/json']['team']
export type Workspace =
  import('./gen/openapi.d.js').operations['getWorkspace']['responses'][200]['content']['application/json']['workspace']
export type Repository =
  import('./gen/openapi.d.js').operations['linkWorkspaceRepository']['responses'][200]['content']['application/json']['repository']
/** @deprecated Use `Workspace` (removed in DIFF-333). */
export type Project =
  import('./gen/openapi.d.js').operations['getProject']['responses'][200]['content']['application/json']['project']
