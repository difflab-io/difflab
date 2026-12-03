// API -------------------------------------------------------------------------
export {
  DEFAULT_DIFFLAB_API_URL,
  difflabEnvSchema,
  loadDifflabConfig,
  projectKeySchema,
  readRepoConfig,
  repoConfigPath,
  repoConfigSchema,
  resolveDifflabPaths,
  validateProjectKey,
  writeRepoConfig,
  type ApiMode,
  type AuthProviderKind,
  type DifflabConfig,
  type DifflabConfigLoadOptions,
  type DifflabPaths,
  type OidcAuthConfig,
  type RemoteApiConfig,
  type RepoConfig,
} from './config.js'
export { DifflabConfigError, InvalidRepoConfig, MissingRepoConfig } from './errors.js'
