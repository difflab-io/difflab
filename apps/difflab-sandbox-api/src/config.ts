import { z } from 'zod'

// Constants -------------------------------------------------------------------
const optionalText = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined)

const positiveInt = (fallback: number) =>
  optionalText
    .transform((v) => (v === undefined ? fallback : Number.parseInt(v, 10)))
    .pipe(z.number().int().positive())

const sandboxApiEnvSchema = z.object({
  HOST: optionalText.transform((v) => v ?? '0.0.0.0'),
  PORT: optionalText
    .transform((v) => (v === undefined ? 8080 : Number.parseInt(v, 10)))
    .pipe(z.number().int().min(0).max(65535)),
  DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required for difflab-sandbox-api'),
  SANDBOX_RUNTIME: optionalText
    .transform((v) => v ?? 'docker')
    .pipe(z.enum(['docker', 'k8s-job', 'agent-sandbox'])),
  SANDBOX_NAMESPACE: optionalText.transform((v) => v ?? 'difflab-sandboxes'),
  SANDBOX_RUNTIME_CLASS: optionalText.transform((v) => v ?? 'gvisor'),
  SANDBOX_DEFAULT_IMAGE: optionalText.transform((v) => v ?? 'debian:bookworm-slim'),
  SANDBOX_AUTO_PROVISION: optionalText
    .transform((v) => v !== 'false' && v !== '0')
    .pipe(z.boolean()),
  SANDBOX_DOCKER_NETWORK: optionalText,
  SANDBOX_API_PUBLIC_URL: optionalText,
  SANDBOX_SERVICE_JWT_SECRET: optionalText.transform(
    (v) => v ?? 'difflab-dev-sandbox-service-jwt-secret',
  ),
  SANDBOX_CALLBACK_SIGNING_SECRET: optionalText.transform(
    (v) => v ?? 'difflab-dev-sandbox-callback-secret',
  ),
  DIFFLAB_ALERT_WEBHOOK_URL: optionalText,
  DIFFLAB_SHUTDOWN_TIMEOUT_MS: positiveInt(10_000),
  SANDBOX_LOCAL_GRACE_MS: positiveInt(15_000),
  SANDBOX_LEASE_SWEEP_MS: positiveInt(10_000),
  SANDBOX_LOCAL_JOB_LEASE_MS: positiveInt(300_000),
  SANDBOX_REMOTE_JOB_LEASE_MS: positiveInt(120_000),
  SANDBOX_PRESENCE_LEASE_MS: positiveInt(60_000),
})

// Types -----------------------------------------------------------------------
/** Validated runtime configuration for `apps/difflab-sandbox-api`. */
export type SandboxApiConfig = z.infer<typeof sandboxApiEnvSchema>

// API -------------------------------------------------------------------------
/** Load and validate `apps/difflab-sandbox-api` configuration from environment variables. */
export function loadSandboxApiConfig(env: NodeJS.ProcessEnv = process.env): SandboxApiConfig {
  return sandboxApiEnvSchema.parse(env)
}
