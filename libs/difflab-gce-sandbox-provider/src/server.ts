import { createSandboxProviderHandler, type SandboxProvider } from 'difflab-sandbox/provider'
import { GceProviderConfigError } from './errors.js'
import {
  createGceSandboxProviderFromEnv,
  gceSandboxProvider,
  type GceSandboxProviderOptions,
} from './provider.js'

// Types -----------------------------------------------------------------------
/** Optional overrides when composing `createGceSandboxProviderHandler`. */
export type CreateGceSandboxProviderHandlerOptions = {
  readonly env?: NodeJS.ProcessEnv
  readonly provider?: SandboxProvider
  readonly providerOptions?: GceSandboxProviderOptions
  readonly signingSecret?: string
  readonly fetchImpl?: typeof fetch
}

// API -------------------------------------------------------------------------
/** Compose `gceSandboxProvider` with `createSandboxProviderHandler` (HMAC-SHA256 webhook endpoints). */
export function createGceSandboxProviderHandler(
  envOrOptions: NodeJS.ProcessEnv | CreateGceSandboxProviderHandlerOptions = process.env,
): (request: Request) => Promise<Response> {
  const isOptionsObj =
    'provider' in envOrOptions ||
    'providerOptions' in envOrOptions ||
    'signingSecret' in envOrOptions ||
    'env' in envOrOptions ||
    'fetchImpl' in envOrOptions

  const opts: CreateGceSandboxProviderHandlerOptions = isOptionsObj
    ? (envOrOptions as CreateGceSandboxProviderHandlerOptions)
    : { env: envOrOptions as NodeJS.ProcessEnv }

  const env = opts.env ?? process.env
  const signingSecret = opts.signingSecret ?? env.DIFFLAB_SANDBOX_WEBHOOK_SECRET?.trim() ?? ''
  if (!signingSecret) {
    throw new GceProviderConfigError(
      'DIFFLAB_SANDBOX_WEBHOOK_SECRET is required to mount the GCE sandbox provider webhook handler',
    )
  }

  const provider =
    opts.provider ??
    (opts.providerOptions
      ? gceSandboxProvider(opts.providerOptions)
      : createGceSandboxProviderFromEnv(env, opts.fetchImpl))

  return createSandboxProviderHandler({ provider, signingSecret })
}

/** Start a standalone Bun HTTP server hosting the HMAC-verified GCE sandbox provider webhook API. */
export function startGceSandboxProviderServer(
  options: CreateGceSandboxProviderHandlerOptions & {
    readonly host?: string
    readonly port?: number
  } = {},
) {
  const env = options.env ?? process.env
  const handler = createGceSandboxProviderHandler(options)
  const port = options.port ?? Number(env.PORT || 8081)
  const hostname = options.host ?? env.HOST ?? '0.0.0.0'
  return Bun.serve({
    hostname,
    port,
    fetch: handler,
  })
}
