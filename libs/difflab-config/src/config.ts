import { constants, readFileSync } from 'node:fs'
import { chmod, mkdir, open, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadConfig } from 'c12'
import { lstatOrNull } from 'utils/fsx'
import { resolveHomeDirectory } from 'utils/osx'
import { tryValidate } from 'utils/zodx'
import { stringify } from 'yaml'
import { z } from 'zod'
import { DifflabConfigError, InvalidRepoConfig } from './errors.js'

// Constants -------------------------------------------------------------------
const REPO_CONFIG_FILE = 'difflab.yaml'
const USER_CONFIG_FILE = 'config.yaml'
const CREDENTIALS_FILE = 'credentials.json'

/** Default dedicated multiplexer session name for dispatched Difflab flows. */
export const DEFAULT_FLOWS_SESSION = 'difflab-flows'

/** Default base directory where Difflab-owned runner repository checkouts live (isolated from user checkouts). */
export const DEFAULT_PROJECTS_DIR = '~/.difflab/checkouts'

/** Default base directory where tmux Git worktrees are created. */
export const DEFAULT_WORKTREES_DIR = '~/.difflab/worktrees'

/** Default remote Difflab API URL targeted by the CLI unless overridden or in local mode. */
export const DEFAULT_DIFFLAB_API_URL = 'https://app.difflab.io'

const optionalText = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined)

const strictWorkspaceKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{2,15}$/, 'Workspace key must be 3-16 uppercase letters or digits')

const portNumberSchema = z
  .number({ message: 'Port must be an integer between 0 and 65535' })
  .int('Port must be an integer between 0 and 65535')
  .min(0, 'Port must be an integer between 0 and 65535')
  .max(65535, 'Port must be an integer between 0 and 65535')

/** Zod schema for canonical uppercase Difflab workspace keys (`3..16` alphanumeric chars). */
export const workspaceKeySchema = z
  .string()
  .transform((value) => value.trim().toUpperCase())
  .pipe(strictWorkspaceKeySchema)

/** @deprecated Temporary alias for `workspaceKeySchema` (removed in DIFF-333). */
export const projectKeySchema = workspaceKeySchema

/** Supported runner execution environments (`auto` detects `remote` inside provisioned sandboxes). */
export const runnerEnvironmentSchema = z.enum(['auto', 'local', 'remote'])

/** Supported local/remote terminal multiplexer backends. */
export const runnerMuxSchema = z.enum(['herdr', 'tmux'])

/** Supported coding harness identifiers (`auto` picks the first installed CLI). */
export const codingHarnessKindSchema = z.enum([
  'auto',
  'agy',
  'claude',
  'codex',
  'opencode',
  'pi',
  'cursor',
])

/** Permission modes passed to coding harness CLIs. */
export const harnessPermissionModeSchema = z.enum(['bypass', 'full-auto', 'default'])

/** Output stream formats emitted by coding harness CLIs. */
export const harnessOutputFormatSchema = z.enum(['stream-json', 'json', 'text'])

/** Post-turn handoff behavior after an autonomous flow finishes in a persistent tab. */
export const harnessPostRunModeSchema = z.enum(['resume-interactive', 'exit'])

/** Cleanup actions for completed tabs/windows inside `difflab-flows`. */
export const runnerCleanupActionSchema = z.enum(['close', 'keep-recent', 'keep'])

/** Policy applied when an in-flight local job lease expires while the laptop is offline. */
export const localInterruptionPolicySchema = z.enum(['mark-interrupted', 'failover-remote'])

/** Zod schema for `runner.cleanup` retention settings in `$DIFFLAB_HOME/config.yaml`. */
export const runnerCleanupConfigSchema = z.strictObject({
  onSuccess: runnerCleanupActionSchema.default('keep-recent'),
  onFailure: runnerCleanupActionSchema.default('keep'),
  maxRetainedWindows: z.number().int().min(0).default(5),
  jobLogRetentionDays: z.number().int().min(1).default(7),
})

/** Zod schema for per-harness CLI configuration overrides in `$DIFFLAB_HOME/config.yaml`. */
export const codingHarnessEntryConfigSchema = z.strictObject({
  binary: z.string().min(1).optional(),
  permissionMode: harnessPermissionModeSchema.optional(),
  outputFormat: harnessOutputFormatSchema.optional(),
  postRun: harnessPostRunModeSchema.optional(),
  model: z.string().min(1).optional(),
  extraArgs: z.array(z.string()).default([]),
})

/** Zod schema for the `harnesses` section of `$DIFFLAB_HOME/config.yaml`. */
export const codingHarnessesConfigSchema = z.strictObject({
  default: codingHarnessKindSchema.default('auto'),
  agy: codingHarnessEntryConfigSchema.optional(),
  claude: codingHarnessEntryConfigSchema.optional(),
  codex: codingHarnessEntryConfigSchema.optional(),
  opencode: codingHarnessEntryConfigSchema.optional(),
  pi: codingHarnessEntryConfigSchema.optional(),
  cursor: codingHarnessEntryConfigSchema.optional(),
})

/** Zod schema for the `runner` section of `$DIFFLAB_HOME/config.yaml`. */
export const runnerConfigSchema = z.strictObject({
  environment: runnerEnvironmentSchema.default('auto'),
  maxConcurrency: z.number().int().min(1, 'maxConcurrency must be an integer >= 1').default(2),
  mux: runnerMuxSchema.default('herdr'),
  session: z.string().min(1).default(DEFAULT_FLOWS_SESSION),
  projectsDir: z.string().min(1).default(DEFAULT_PROJECTS_DIR),
  worktreesDir: z.string().min(1).default(DEFAULT_WORKTREES_DIR),
  agent: codingHarnessKindSchema.default('auto'),
  cleanup: runnerCleanupConfigSchema.default({
    onSuccess: 'keep-recent',
    onFailure: 'keep',
    maxRetainedWindows: 5,
    jobLogRetentionDays: 7,
  }),
  repos: z.record(z.string(), z.string().min(1)).default({}),
})

/** Zod schema for user-level `$DIFFLAB_HOME/config.yaml` (`schemaVersion: 1`). */
export const userConfigSchema = z.strictObject({
  schemaVersion: z.literal(1).default(1),
  runner: runnerConfigSchema.default({
    environment: 'auto',
    maxConcurrency: 2,
    mux: 'herdr',
    session: DEFAULT_FLOWS_SESSION,
    projectsDir: DEFAULT_PROJECTS_DIR,
    worktreesDir: DEFAULT_WORKTREES_DIR,
    agent: 'auto',
    cleanup: {
      onSuccess: 'keep-recent',
      onFailure: 'keep',
      maxRetainedWindows: 5,
      jobLogRetentionDays: 7,
    },
    repos: {},
  }),
  harnesses: codingHarnessesConfigSchema.default({
    default: 'auto',
  }),
})

/** Zod schema validating all Difflab environment variables in one pass. */
export const difflabEnvSchema = z.object({
  DIFFLAB_HOME: optionalText,
  DIFFLAB_MODE: optionalText.pipe(z.enum(['local', 'cloud']).optional()),
  DATABASE_URL: optionalText,
  DIFFLAB_API_URL: optionalText,
  DIFFLAB_API_TOKEN: optionalText,
  DIFFLAB_SYNC_TOKEN: optionalText,
  DIFFLAB_ORG: optionalText,
  DIFFLAB_WORKSPACE: optionalText,
  DIFFLAB_MIN_CLIENT_VERSION: optionalText,
  DIFFLAB_LATEST_CLIENT_VERSION: optionalText,
  DIFFLAB_AUTH_PROVIDER: optionalText.pipe(z.enum(['local', 'token', 'oidc']).optional()),
  OIDC_ISSUER_URL: optionalText.pipe(z.url('OIDC_ISSUER_URL must be a valid URL').optional()),
  OIDC_CLIENT_ID: optionalText,
  OIDC_CLIENT_SECRET: optionalText,
  SESSION_SECRET: optionalText,
  DIFFLAB_STORAGE_PROVIDER: optionalText.pipe(z.enum(['none', 's3', 'gcs']).optional()),
  DIFFLAB_STORAGE_BUCKET: optionalText,
  DIFFLAB_STORAGE_REGION: optionalText,
  DIFFLAB_STORAGE_ENDPOINT: optionalText.pipe(
    z.url('DIFFLAB_STORAGE_ENDPOINT must be a valid URL').optional(),
  ),
  DIFFLAB_STORAGE_ACCESS_KEY_ID: optionalText,
  DIFFLAB_STORAGE_SECRET_ACCESS_KEY: optionalText,
  DIFFLAB_STORAGE_FORCE_PATH_STYLE: optionalText.pipe(z.enum(['true', 'false']).optional()),
  DIFFLAB_STORAGE_PROJECT_ID: optionalText,
  HOST: optionalText,
  PORT: optionalText
    .transform((value) => (value === undefined ? undefined : Number(value)))
    .pipe(portNumberSchema.optional()),
  DIFFLAB_LOG_FORMAT: optionalText.pipe(z.enum(['text', 'jsonl']).optional()),
  DIFFLAB_ENCRYPTION_KEY: optionalText,
  DIFFLAB_PUBLIC_URL: optionalText.pipe(z.url('DIFFLAB_PUBLIC_URL must be a valid URL').optional()),
  DIFFLAB_ALERT_WEBHOOK_URL: optionalText.pipe(
    z.url('DIFFLAB_ALERT_WEBHOOK_URL must be a valid URL').optional(),
  ),
  DATABASE_DIRECT_URL: optionalText,
  DIRECT_URL: optionalText,
  SANDBOX_RUNTIME: optionalText.pipe(z.enum(['agent-sandbox', 'k8s-job']).optional()),
  SANDBOX_NAMESPACE: optionalText,
  SANDBOX_RUNTIME_CLASS: optionalText,
  SANDBOX_TEMPLATE_NAME: optionalText,
  SANDBOX_DEFAULT_IMAGE: optionalText,
  SANDBOX_IMAGE_PULL_POLICY: optionalText.pipe(
    z.enum(['Always', 'IfNotPresent', 'Never']).optional(),
  ),
  SANDBOX_IDLE_TTL_SECONDS: optionalText
    .transform((value) => (value === undefined ? undefined : Number(value)))
    .pipe(
      z
        .number()
        .int('SANDBOX_IDLE_TTL_SECONDS must be an integer >= 1')
        .min(1, 'SANDBOX_IDLE_TTL_SECONDS must be >= 1')
        .optional(),
    ),
  SANDBOX_WORKSPACE_STORAGE_SIZE: optionalText,
  SANDBOX_RUNNER_JWT_SECRET: optionalText,
  SANDBOX_BOOTSTRAP_TOKEN: optionalText,
  DIFFLAB_SANDBOX_ID: optionalText,
  DIFFLAB_WEBHOOK_RETENTION_DAYS: optionalText
    .transform((value) => (value === undefined ? undefined : Number(value)))
    .pipe(
      z
        .number()
        .int('DIFFLAB_WEBHOOK_RETENTION_DAYS must be an integer >= 1')
        .min(1, 'DIFFLAB_WEBHOOK_RETENTION_DAYS must be >= 1')
        .optional(),
    ),
  GITHUB_WEBHOOK_SECRET: optionalText,
  LINEAR_WEBHOOK_SECRET: optionalText,
  DIFFLAB_RUNNER_TOKEN: optionalText,
  DIFFLAB_RUNNER_WS_URL: optionalText,
  DIFFLAB_RUNNER_ENVIRONMENT: optionalText.pipe(runnerEnvironmentSchema.optional()),
  DIFFLAB_RUNNER_MAX_CONCURRENCY: optionalText
    .transform((value) => (value === undefined ? undefined : Number(value)))
    .pipe(z.number().int().min(1, 'DIFFLAB_RUNNER_MAX_CONCURRENCY must be >= 1').optional()),
  DIFFLAB_RUNNER_MUX: optionalText.pipe(runnerMuxSchema.optional()),
  DIFFLAB_RUNNER_SESSION: optionalText,
  DIFFLAB_RUNNER_PROJECTS_DIR: optionalText,
  DIFFLAB_RUNNER_WORKTREES_DIR: optionalText,
  DIFFLAB_RUNNER_AGENT: optionalText.pipe(codingHarnessKindSchema.optional()),
  DIFFLAB_HARNESS_DEFAULT: optionalText.pipe(codingHarnessKindSchema.optional()),
  DIFFLAB_HARNESS_POST_RUN: optionalText.pipe(harnessPostRunModeSchema.optional()),
})

/** Zod schema for legacy `schemaVersion: 1` `difflab.yaml` manifests (`project.id`). */
export const repoConfigV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  project: z.strictObject({
    id: strictWorkspaceKeySchema,
  }),
})

/** Zod schema for canonical `schemaVersion: 2` `difflab.yaml` manifests (`workspace.id`). */
export const repoConfigV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  workspace: z.strictObject({
    id: strictWorkspaceKeySchema,
  }),
})

/** Zod schema accepting both `schemaVersion: 1` and `schemaVersion: 2` `difflab.yaml` manifests. */
export const repoConfigSchema = z.union([repoConfigV2Schema, repoConfigV1Schema])

/** Zod schema for CLI OIDC session credentials persisted in `~/.difflab/credentials.json`. */
export const storedCredentialsSchema = z.object({
  apiUrl: z.url('apiUrl must be a valid URL'),
  token: z.string().min(1, 'token is required'),
  organizationId: z.string().min(1).optional(),
  handle: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  expiresAt: z.string().min(1).optional(),
})

// Types -----------------------------------------------------------------------
type DifflabEnv = z.infer<typeof difflabEnvSchema>

/** Deployment mode for `difflab-web` and `difflab-cli` (`local` SQLite or `cloud` PostgreSQL). */
export type ApiMode = 'local' | 'cloud'

/** Authentication provider mode for `difflab-web`. */
export type AuthProviderKind = 'local' | 'token' | 'oidc'

/** Object storage backend provider for remote `.difflab/` artifact sync. */
export type StorageProviderKind = 'none' | 's3' | 'gcs'

/** S3-compatible object storage configuration (self-hosted VersityGW, AWS S3, R2, or emulator). */
export type S3StorageConfig = {
  readonly bucket: string
  readonly region: string
  readonly endpoint?: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly forcePathStyle: boolean
}

/** Google Cloud Storage configuration (SaaS `difflab.io`). */
export type GcsStorageConfig = {
  readonly bucket: string
  readonly projectId?: string
  readonly clientEmail?: string
  readonly privateKey?: string
}

/** Resolved artifact object storage configuration. */
export type ArtifactStorageConfig =
  | { readonly provider: 'none' }
  | { readonly provider: 's3'; readonly s3: S3StorageConfig }
  | { readonly provider: 'gcs'; readonly gcs: GcsStorageConfig }

/** Generic OpenID Connect provider configuration resolved from `OIDC_*` environment variables. */
export type OidcAuthConfig = {
  readonly issuerUrl: string
  readonly clientId: string
  readonly clientSecret: string
  readonly sessionSecret: string
}

/** CLI OIDC session credentials persisted in `~/.difflab/credentials.json`. */
export type StoredCredentials = z.infer<typeof storedCredentialsSchema>

/** Runner execution environment mode (`auto`, `local`, or `remote`). */
export type RunnerEnvironment = z.infer<typeof runnerEnvironmentSchema>

/** Terminal multiplexer backend selected for runner execution (`herdr` or `tmux`). */
export type RunnerMux = z.infer<typeof runnerMuxSchema>

/** Coding harness identifier (`auto`, `agy`, `claude`, `codex`, `opencode`, `pi`, or `cursor`). */
export type CodingHarnessKind = z.infer<typeof codingHarnessKindSchema>

/** Permission mode passed to coding harness CLIs. */
export type HarnessPermissionMode = z.infer<typeof harnessPermissionModeSchema>

/** Structured or plain output format emitted by coding harness CLIs. */
export type HarnessOutputFormat = z.infer<typeof harnessOutputFormatSchema>

/** Post-turn handoff mode for persistent tabs (`resume-interactive` or `exit`). */
export type HarnessPostRunMode = z.infer<typeof harnessPostRunModeSchema>

/** Cleanup retention action for finished tabs/windows in `difflab-flows`. */
export type RunnerCleanupAction = z.infer<typeof runnerCleanupActionSchema>

/** Policy applied when a local job lease expires while the workstation is offline. */
export type LocalInterruptionPolicy = z.infer<typeof localInterruptionPolicySchema>

/** Resolved `runner.cleanup` configuration from `$DIFFLAB_HOME/config.yaml`. */
export type RunnerCleanupConfig = z.infer<typeof runnerCleanupConfigSchema>

/** Per-harness CLI override entry from `$DIFFLAB_HOME/config.yaml`. */
export type CodingHarnessEntryConfig = z.infer<typeof codingHarnessEntryConfigSchema>

/** Resolved `harnesses` configuration block from `$DIFFLAB_HOME/config.yaml`. */
export type CodingHarnessesConfig = z.infer<typeof codingHarnessesConfigSchema>

/** Resolved `runner` configuration block from `$DIFFLAB_HOME/config.yaml`. */
export type RunnerConfig = z.infer<typeof runnerConfigSchema>

/** Resolved user-level `$DIFFLAB_HOME/config.yaml` configuration. */
export type UserConfig = z.infer<typeof userConfigSchema>

/** Partial user configuration input accepted by `writeUserConfig`. */
export type UserConfigInput = {
  readonly schemaVersion?: 1
  readonly runner?: Partial<Omit<RunnerConfig, 'cleanup' | 'repos'>> & {
    readonly cleanup?: Partial<RunnerCleanupConfig>
    readonly repos?: Record<string, string>
  }
  readonly harnesses?: Partial<CodingHarnessesConfig>
}

/** Options controlling `readUserConfig` environment overrides. */
export type ReadUserConfigOptions = {
  readonly env?: NodeJS.ProcessEnv
}

/** Resolved filesystem paths under a Difflab state root directory. */
export type DifflabPaths = {
  root: string
  workspaces: string
  legacyProjects: string
  templates: string
  database: string
  legacyDatabase: string
  credentials: string
  userConfig: string
}

/** Remote HTTP JSON API target derived from environment variables. */
export type RemoteApiConfig = {
  apiUrl: string
  token?: string
  organizationId?: string
  deprecatedWorkspaceEnv?: boolean
}

/** Strongly typed Difflab runtime configuration loaded from environment variables. */
export type DifflabConfig = {
  readonly mode: ApiMode
  readonly authProvider: AuthProviderKind
  readonly oidc: OidcAuthConfig | null
  readonly paths: DifflabPaths
  readonly host: string
  readonly port: number
  readonly databaseUrl?: string
  readonly databaseDirectUrl?: string
  readonly apiToken?: string
  readonly minClientVersion?: string
  readonly latestClientVersion?: string
  readonly storage: ArtifactStorageConfig
  readonly remote: RemoteApiConfig | null
}

/** Canonical `schemaVersion: 2` repository manifest written by `difflab init` and `difflab migrate`. */
export type RepoConfigV2 = z.infer<typeof repoConfigV2Schema>

/** Legacy `schemaVersion: 1` repository manifest accepted during the transition window. */
export type RepoConfigV1 = z.infer<typeof repoConfigV1Schema>

/** Normalized repository-local `difflab.yaml` configuration returned by `readRepoConfig`. */
export type RepoConfig = {
  schemaVersion: 1 | 2
  workspace: { id: string }
  legacyProjectSchema: boolean
}

/** Options for loading a `DifflabConfig` snapshot. */
export type DifflabConfigLoadOptions = {
  home?: string
  root?: string
  env?: NodeJS.ProcessEnv
}

/** Options controlling `readRepoConfig` behavior. */
export type ReadRepoConfigOptions = {
  /** Automatically upgrade valid `schemaVersion: 1` manifests to `schemaVersion: 2` atomically (default `true`). */
  autoMigrate?: boolean
  /** Optional warning sink when automatic upgrade fails without corrupting the existing file. */
  onMigrationWarning?: (message: string) => void
}

/** Options for writing `difflab.yaml`. */
export type WriteRepoConfigOptions = {
  overwrite?: boolean
}

// API -------------------------------------------------------------------------
/** Validate environment variables with Zod in one pass and return a typed `DifflabConfig`. */
export function loadDifflabConfig(options: DifflabConfigLoadOptions = {}): DifflabConfig {
  const result = tryValidate(difflabEnvSchema, options.env ?? process.env)
  if (!result.ok) {
    throw new DifflabConfigError(`Invalid Difflab configuration: ${result.error}`, {
      cause: result.cause,
    })
  }
  const parsed = result.data
  const root = resolveRoot(options.root, options.home, parsed.DIFFLAB_HOME)
  const mode: ApiMode = parsed.DIFFLAB_MODE ?? (parsed.DATABASE_URL ? 'cloud' : 'local')
  const authProviderKind: AuthProviderKind =
    parsed.DIFFLAB_AUTH_PROVIDER ??
    (parsed.OIDC_ISSUER_URL
      ? 'oidc'
      : parsed.DIFFLAB_API_TOKEN
        ? 'token'
        : mode === 'local'
          ? 'local'
          : 'token')
  const oidc = resolveOidcConfig(authProviderKind, parsed)
  const storage = resolveStorageConfig(parsed)
  const stored = readStoredCredentials(root)
  const useLocalDirect = parsed.DIFFLAB_MODE === 'local' && !parsed.DIFFLAB_API_URL
  const organizationId =
    parsed.DIFFLAB_ORG ?? parsed.DIFFLAB_WORKSPACE ?? stored?.handle ?? stored?.organizationId
  const deprecatedWorkspaceEnv = !parsed.DIFFLAB_ORG && Boolean(parsed.DIFFLAB_WORKSPACE)

  return {
    mode,
    authProvider: authProviderKind,
    oidc,
    paths: {
      root,
      workspaces: join(root, 'workspaces'),
      legacyProjects: join(root, 'projects'),
      templates: join(root, 'templates'),
      database: join(root, 'local.sqlite'),
      legacyDatabase: join(root, 'difflab.sqlite'),
      credentials: join(root, CREDENTIALS_FILE),
      userConfig: join(root, USER_CONFIG_FILE),
    },
    host: parsed.HOST ?? '127.0.0.1',
    port: parsed.PORT ?? (mode === 'local' ? 0 : 8787),
    databaseUrl: parsed.DATABASE_URL,
    databaseDirectUrl: parsed.DATABASE_DIRECT_URL ?? parsed.DIRECT_URL ?? parsed.DATABASE_URL,
    apiToken: parsed.DIFFLAB_API_TOKEN,
    minClientVersion: parsed.DIFFLAB_MIN_CLIENT_VERSION,
    latestClientVersion: parsed.DIFFLAB_LATEST_CLIENT_VERSION,
    storage,
    remote: useLocalDirect
      ? null
      : {
          apiUrl: parsed.DIFFLAB_API_URL ?? stored?.apiUrl ?? DEFAULT_DIFFLAB_API_URL,
          token: parsed.DIFFLAB_API_TOKEN ?? parsed.DIFFLAB_SYNC_TOKEN ?? stored?.token,
          organizationId,
          ...(deprecatedWorkspaceEnv ? { deprecatedWorkspaceEnv: true } : {}),
        },
  }
}

/** Resolve Difflab state paths from an optional `home` directory or `DIFFLAB_HOME`. */
export function resolveDifflabPaths(
  home?: string,
  env: NodeJS.ProcessEnv = process.env,
): DifflabPaths {
  return loadDifflabConfig({ home, env }).paths
}

/** Normalize and validate a canonical uppercase Difflab workspace key. */
export function validateWorkspaceKey(raw: string): string {
  const result = tryValidate(workspaceKeySchema, raw)
  if (!result.ok) throw new DifflabConfigError(result.error, { cause: result.cause })
  return result.data
}

/** @deprecated Temporary alias for `validateWorkspaceKey` (removed in DIFF-333). */
export const validateProjectKey = validateWorkspaceKey

/** Return the expected path to `difflab.yaml` inside repository root `dir`. */
export function repoConfigPath(dir: string): string {
  return join(dir, REPO_CONFIG_FILE)
}

/** Load and validate `difflab.yaml` (`v1` or `v2`) from `dir` via `c12`, atomically upgrading `v1` to `v2` by default. */
export async function readRepoConfig(
  dir: string,
  options: ReadRepoConfigOptions = {},
): Promise<RepoConfig | null> {
  const file = repoConfigPath(dir)
  if (!(await lstatOrNull(file))) return null
  let raw: unknown
  try {
    const loaded = await loadConfig({
      cwd: dir,
      configFile: REPO_CONFIG_FILE,
      rcFile: false,
      globalRc: false,
      packageJson: false,
      dotenv: false,
    })
    raw = loaded.config
  } catch (error) {
    throw new InvalidRepoConfig(
      `Invalid difflab.yaml (${file}): malformed YAML. Run \`difflab migrate\` or \`/difflab-doctor --fix\` to repair it.`,
      { cause: error },
    )
  }

  const version =
    raw && typeof raw === 'object' && 'schemaVersion' in raw
      ? (raw as { schemaVersion?: unknown }).schemaVersion
      : undefined
  if (version === 1) {
    const v1 = tryValidate(repoConfigV1Schema, raw)
    if (!v1.ok) {
      throw new InvalidRepoConfig(
        `Invalid difflab.yaml (${file}): ${v1.error}. Run \`difflab migrate\` or \`/difflab-doctor --fix\` to repair it.`,
        { cause: v1.cause },
      )
    }
    const workspaceId = v1.data.project.id
    if (options.autoMigrate !== false) {
      try {
        await writeRepoConfig({ schemaVersion: 2, workspace: { id: workspaceId } }, dir, {
          overwrite: true,
        })
        return {
          schemaVersion: 2,
          workspace: { id: workspaceId },
          legacyProjectSchema: false,
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        const warning = `Warning: could not auto-migrate ${file} from schemaVersion 1 to 2 (${reason}). Original file was left intact; run \`difflab migrate\` or \`/difflab-doctor --fix\` to repair it.`
        if (options.onMigrationWarning) {
          options.onMigrationWarning(warning)
        } else {
          process.stderr.write(`${warning}\n`)
        }
      }
    }
    return {
      schemaVersion: 1,
      workspace: { id: workspaceId },
      legacyProjectSchema: true,
    }
  }

  const v2 = tryValidate(repoConfigV2Schema, raw)
  if (!v2.ok) {
    throw new InvalidRepoConfig(
      `Invalid difflab.yaml (${file}): ${v2.error}. Run \`difflab migrate\` or \`/difflab-doctor --fix\` to repair it.`,
      { cause: v2.cause },
    )
  }
  return {
    schemaVersion: 2,
    workspace: { id: v2.data.workspace.id },
    legacyProjectSchema: false,
  }
}

/** Write canonical `schemaVersion: 2` `difflab.yaml` in `dir` (exclusive by default; atomic replace when `overwrite: true`). */
export async function writeRepoConfig(
  config: RepoConfigV2,
  dir: string,
  options: WriteRepoConfigOptions = {},
): Promise<string> {
  const result = tryValidate(repoConfigV2Schema, config)
  if (!result.ok) {
    throw new InvalidRepoConfig(`Invalid difflab.yaml: ${result.error}`, { cause: result.cause })
  }
  const file = repoConfigPath(dir)
  const content = stringify(result.data)
  if (options.overwrite) {
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
    await writeFile(tmp, content, { encoding: 'utf8', mode: 0o644 })
    try {
      await rename(tmp, file)
    } catch (error) {
      await rm(tmp, { force: true })
      throw error
    }
    return file
  }
  const handle = await open(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  )
  try {
    await handle.writeFile(content, 'utf8')
  } catch (error) {
    await handle.close()
    await rm(file, { force: true })
    throw error
  } finally {
    await handle.close()
  }
  return file
}

/** Return the expected path to `config.yaml` inside Difflab state root `root`. */
export function userConfigPath(root: string): string {
  return join(root, USER_CONFIG_FILE)
}

/** Return a fresh validated default `UserConfig` matching `$DIFFLAB_HOME/config.yaml` defaults. */
export function defaultUserConfig(): UserConfig {
  return userConfigSchema.parse({})
}

/** Load and validate `$DIFFLAB_HOME/config.yaml` via `c12` and apply `DIFFLAB_RUNNER_*` / `DIFFLAB_HARNESS_*` overrides. */
export async function readUserConfig(
  root: string,
  options: ReadUserConfigOptions = {},
): Promise<UserConfig> {
  const file = userConfigPath(root)
  const env = options.env ?? process.env
  let raw: unknown = {}

  if (await lstatOrNull(file)) {
    try {
      const loaded = await loadConfig({
        cwd: root,
        configFile: USER_CONFIG_FILE,
        rcFile: false,
        globalRc: false,
        packageJson: false,
        dotenv: false,
      })
      raw = loaded.config ?? {}
    } catch (error) {
      throw new DifflabConfigError(`Invalid config.yaml (${file}): malformed YAML`, {
        cause: error,
      })
    }
  }

  const baseResult = tryValidate(userConfigSchema, raw)
  if (!baseResult.ok) {
    throw new DifflabConfigError(`Invalid config.yaml (${file}): ${baseResult.error}`, {
      cause: baseResult.cause,
    })
  }

  return applyUserConfigEnvOverrides(baseResult.data, env)
}

/** Validate and atomically write `$DIFFLAB_HOME/config.yaml` under `root`, merging omitted defaults. */
export async function writeUserConfig(root: string, config: UserConfigInput): Promise<UserConfig> {
  const mergedInput = {
    schemaVersion: 1 as const,
    runner: {
      ...defaultUserConfig().runner,
      ...config.runner,
      cleanup: {
        ...defaultUserConfig().runner.cleanup,
        ...config.runner?.cleanup,
      },
      repos: {
        ...config.runner?.repos,
      },
    },
    harnesses: {
      ...defaultUserConfig().harnesses,
      ...config.harnesses,
    },
  }
  const result = tryValidate(userConfigSchema, mergedInput)
  if (!result.ok) {
    throw new DifflabConfigError(`Invalid config.yaml: ${result.error}`, {
      cause: result.cause,
    })
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const file = userConfigPath(root)
  const tempFile = `${file}.tmp.${process.pid}.${Date.now()}`
  const body = stringify(result.data)
  try {
    await writeFile(tempFile, body, { encoding: 'utf8', mode: 0o644 })
    await rename(tempFile, file)
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => undefined)
    throw error
  }
  return result.data
}

/** Return the expected path to `credentials.json` inside Difflab state root `root`. */
export function credentialsPath(root: string): string {
  return join(root, CREDENTIALS_FILE)
}

/** Read and validate stored CLI credentials from `<root>/credentials.json`, returning `null` if absent, invalid, or expired. */
export function readStoredCredentials(root: string): StoredCredentials | null {
  const file = credentialsPath(root)
  let rawText: string
  try {
    rawText = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText)
  } catch {
    return null
  }
  const result = tryValidate(storedCredentialsSchema, parsedJson)
  if (!result.ok) return null
  if (result.data.expiresAt) {
    const expiresMs = Date.parse(result.data.expiresAt)
    if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
      return null
    }
  }
  return result.data
}

/** Atomically write CLI credentials to `<root>/credentials.json` with `0600` file permissions. */
export async function writeStoredCredentials(
  root: string,
  credentials: StoredCredentials,
): Promise<string> {
  const result = tryValidate(storedCredentialsSchema, credentials)
  if (!result.ok) {
    throw new DifflabConfigError(`Invalid credentials: ${result.error}`, { cause: result.cause })
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const file = credentialsPath(root)
  const tempFile = `${file}.tmp.${process.pid}.${Date.now()}`
  const body = `${JSON.stringify(result.data, null, 2)}\n`
  try {
    await writeFile(tempFile, body, { encoding: 'utf8', mode: 0o600 })
    await chmod(tempFile, 0o600)
    await rename(tempFile, file)
    await chmod(file, 0o600)
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => undefined)
    throw error
  }
  return file
}

/** Remove `<root>/credentials.json` if present, returning `true` when a file was deleted. */
export async function deleteStoredCredentials(root: string): Promise<boolean> {
  const file = credentialsPath(root)
  try {
    await unlink(file)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return false
    throw error
  }
}

// Helpers ---------------------------------------------------------------------
function applyUserConfigEnvOverrides(base: UserConfig, env: NodeJS.ProcessEnv): UserConfig {
  const envPatch: Record<string, unknown> = {}
  const runnerOverrides: Record<string, unknown> = { ...base.runner }
  const harnessesOverrides: Record<string, unknown> = { ...base.harnesses }

  if (env.DIFFLAB_RUNNER_ENVIRONMENT?.trim()) {
    runnerOverrides.environment = env.DIFFLAB_RUNNER_ENVIRONMENT.trim()
  }
  if (env.DIFFLAB_RUNNER_MAX_CONCURRENCY?.trim()) {
    const parsedMax = Number(env.DIFFLAB_RUNNER_MAX_CONCURRENCY.trim())
    runnerOverrides.maxConcurrency = parsedMax
  }
  if (env.DIFFLAB_RUNNER_MUX?.trim()) {
    runnerOverrides.mux = env.DIFFLAB_RUNNER_MUX.trim()
  }
  if (env.DIFFLAB_RUNNER_SESSION?.trim()) {
    runnerOverrides.session = env.DIFFLAB_RUNNER_SESSION.trim()
  }
  if (env.DIFFLAB_RUNNER_PROJECTS_DIR?.trim()) {
    runnerOverrides.projectsDir = env.DIFFLAB_RUNNER_PROJECTS_DIR.trim()
  }
  if (env.DIFFLAB_RUNNER_WORKTREES_DIR?.trim()) {
    runnerOverrides.worktreesDir = env.DIFFLAB_RUNNER_WORKTREES_DIR.trim()
  }
  if (env.DIFFLAB_RUNNER_AGENT?.trim()) {
    runnerOverrides.agent = env.DIFFLAB_RUNNER_AGENT.trim()
    harnessesOverrides.default = env.DIFFLAB_RUNNER_AGENT.trim()
  }
  if (env.DIFFLAB_HARNESS_DEFAULT?.trim()) {
    harnessesOverrides.default = env.DIFFLAB_HARNESS_DEFAULT.trim()
    runnerOverrides.agent = env.DIFFLAB_HARNESS_DEFAULT.trim()
  }
  if (env.DIFFLAB_HARNESS_POST_RUN?.trim()) {
    const postRun = env.DIFFLAB_HARNESS_POST_RUN.trim()
    const targetHarness =
      typeof harnessesOverrides.default === 'string' && harnessesOverrides.default !== 'auto'
        ? harnessesOverrides.default
        : 'agy'
    const existingEntry =
      typeof harnessesOverrides[targetHarness] === 'object' && harnessesOverrides[targetHarness]
        ? (harnessesOverrides[targetHarness] as Record<string, unknown>)
        : {}
    harnessesOverrides[targetHarness] = { ...existingEntry, postRun }
  }

  envPatch.schemaVersion = base.schemaVersion
  envPatch.runner = runnerOverrides
  envPatch.harnesses = harnessesOverrides

  const validated = tryValidate(userConfigSchema, envPatch)
  if (!validated.ok) {
    throw new DifflabConfigError(
      `Invalid Difflab runner environment overrides: ${validated.error}`,
      { cause: validated.cause },
    )
  }
  return validated.data
}

function resolveStorageConfig(parsed: DifflabEnv): ArtifactStorageConfig {
  const provider: StorageProviderKind = parsed.DIFFLAB_STORAGE_PROVIDER ?? 'none'
  if (provider === 'none') {
    return { provider: 'none' }
  }
  if (provider === 's3') {
    const missing: string[] = []
    if (!parsed.DIFFLAB_STORAGE_BUCKET) {
      missing.push('DIFFLAB_STORAGE_BUCKET is required when DIFFLAB_STORAGE_PROVIDER=s3')
    }
    if (!parsed.DIFFLAB_STORAGE_ACCESS_KEY_ID) {
      missing.push('DIFFLAB_STORAGE_ACCESS_KEY_ID is required when DIFFLAB_STORAGE_PROVIDER=s3')
    }
    if (!parsed.DIFFLAB_STORAGE_SECRET_ACCESS_KEY) {
      missing.push('DIFFLAB_STORAGE_SECRET_ACCESS_KEY is required when DIFFLAB_STORAGE_PROVIDER=s3')
    }
    if (missing.length > 0) {
      throw new DifflabConfigError(`Invalid Difflab configuration: ${missing.join('; ')}`)
    }
    return {
      provider: 's3',
      s3: {
        bucket: parsed.DIFFLAB_STORAGE_BUCKET!,
        region: parsed.DIFFLAB_STORAGE_REGION ?? 'us-east-1',
        endpoint: parsed.DIFFLAB_STORAGE_ENDPOINT,
        accessKeyId: parsed.DIFFLAB_STORAGE_ACCESS_KEY_ID!,
        secretAccessKey: parsed.DIFFLAB_STORAGE_SECRET_ACCESS_KEY!,
        forcePathStyle:
          parsed.DIFFLAB_STORAGE_FORCE_PATH_STYLE === 'true' ||
          Boolean(parsed.DIFFLAB_STORAGE_ENDPOINT),
      },
    }
  }
  if (!parsed.DIFFLAB_STORAGE_BUCKET) {
    throw new DifflabConfigError(
      'Invalid Difflab configuration: DIFFLAB_STORAGE_BUCKET is required when DIFFLAB_STORAGE_PROVIDER=gcs',
    )
  }
  return {
    provider: 'gcs',
    gcs: {
      bucket: parsed.DIFFLAB_STORAGE_BUCKET,
      projectId: parsed.DIFFLAB_STORAGE_PROJECT_ID,
      clientEmail: parsed.DIFFLAB_STORAGE_ACCESS_KEY_ID,
      privateKey: parsed.DIFFLAB_STORAGE_SECRET_ACCESS_KEY?.replace(/\\n/g, '\n'),
    },
  }
}

function resolveOidcConfig(
  authProviderKind: AuthProviderKind,
  parsed: DifflabEnv,
): OidcAuthConfig | null {
  if (authProviderKind !== 'oidc') return null
  const missing: string[] = []
  if (!parsed.OIDC_ISSUER_URL)
    missing.push('OIDC_ISSUER_URL is required when DIFFLAB_AUTH_PROVIDER=oidc')
  if (!parsed.OIDC_CLIENT_ID)
    missing.push('OIDC_CLIENT_ID is required when DIFFLAB_AUTH_PROVIDER=oidc')
  if (!parsed.OIDC_CLIENT_SECRET) {
    missing.push('OIDC_CLIENT_SECRET is required when DIFFLAB_AUTH_PROVIDER=oidc')
  }
  if (!parsed.SESSION_SECRET)
    missing.push('SESSION_SECRET is required when DIFFLAB_AUTH_PROVIDER=oidc')
  if (missing.length > 0) {
    throw new DifflabConfigError(`Invalid Difflab configuration: ${missing.join('; ')}`)
  }
  return {
    issuerUrl: parsed.OIDC_ISSUER_URL!,
    clientId: parsed.OIDC_CLIENT_ID!,
    clientSecret: parsed.OIDC_CLIENT_SECRET!,
    sessionSecret: parsed.SESSION_SECRET!,
  }
}

function resolveRoot(explicitRoot?: string, home?: string, envDifflabHome?: string): string {
  if (explicitRoot) return resolve(explicitRoot)
  if (home) return join(resolveHomeDirectory(home), '.difflab')
  if (envDifflabHome) return resolve(envDifflabHome)
  const runtimeHome = process.env.HOME || process.env.USERPROFILE || homedir()
  return join(runtimeHome, '.difflab')
}
