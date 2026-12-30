// Constants -------------------------------------------------------------------
/**
 * Control-plane and host secrets that MUST NEVER be injected into sandbox or local job containers.
 * Matches exact names or prefixes (case-insensitive).
 */
const FORBIDDEN_SECRET_EXACT = new Set([
  'DATABASE_URL',
  'DATABASE_DIRECT_URL',
  'DIRECT_URL',
  'SESSION_SECRET',
  'DIFFLAB_ENCRYPTION_KEY',
  'DIFFLAB_API_TOKEN',
  'DIFFLAB_RUNNER_TOKEN',
  'SANDBOX_RUNNER_JWT_SECRET',
  'SANDBOX_SERVICE_JWT_SECRET',
  'SANDBOX_CALLBACK_SIGNING_SECRET',
  'GITHUB_WEBHOOK_SECRET',
  'LINEAR_WEBHOOK_SECRET',
  'DIFFLAB_STORAGE_ACCESS_KEY_ID',
  'DIFFLAB_STORAGE_SECRET_ACCESS_KEY',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'SSH_AUTH_SOCK',
  'SSH_AGENT_PID',
])

const FORBIDDEN_SECRET_PREFIXES = [
  'OIDC_',
  'BETTER_AUTH_',
  'POSTGRES_',
  'PGPASSWORD',
  'SANDBOX_CALLBACK_',
  'SANDBOX_SERVICE_',
  'DIFFLAB_STORAGE_SECRET',
  'DIFFLAB_SSH_',
] as const

// API -------------------------------------------------------------------------
/**
 * Filter container environment variables so control-plane secrets, host runner JWTs,
 * database credentials, OIDC secrets, and SSH agent sockets never enter sandbox containers.
 * Note: `SANDBOX_BOOTSTRAP_TOKEN` (ephemeral single-use remote runner token) and `DIFFLAB_SYNC_TOKEN`
 * (short-lived per-job sync JWT) are explicitly allowed only when passed deliberately by the caller.
 */
export function filterSandboxContainerEnv(
  env: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
  const safe: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (isForbiddenSandboxSecretKey(key)) continue
    safe[key] = value
  }
  return safe
}

/** Return true if `key` is a forbidden control-plane secret that must never enter a sandbox container. */
export function isForbiddenSandboxSecretKey(key: string): boolean {
  const upper = key.trim().toUpperCase()
  if (!upper) return true
  if (FORBIDDEN_SECRET_EXACT.has(upper)) return true
  return FORBIDDEN_SECRET_PREFIXES.some((prefix) => upper.startsWith(prefix))
}
