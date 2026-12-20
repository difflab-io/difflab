import { createHmac, timingSafeEqual } from 'node:crypto'
import { muxBackendSchema, type MuxBackend, type SandboxProviderKind } from 'difflab-db'
import { z } from 'zod'
import { sanitizeMuxSessionName } from '../workstation.js'

// Constants -------------------------------------------------------------------
/** HTTP header carrying the `sha256=<hex>` HMAC signature on webhook sandbox provider requests. */
export const SANDBOX_PROVIDER_SIGNATURE_HEADER = 'x-difflab-signature'

// Types -----------------------------------------------------------------------
/** Zod schema validating compute-layer acquire requests sent to a `SandboxProvider`. */
export const providerAcquireInputSchema = z.object({
  orgId: z.string().min(1),
  orgSlug: z.string().min(1),
  workspaceKey: z.string().min(1),
  userId: z.string().min(1),
  instanceName: z.string().min(1),
  mergedMiseToml: z.string(),
  fnoxToml: z.string().nullable(),
  muxBackend: muxBackendSchema,
  muxSession: z.string().min(1),
  flowRunId: z.string().optional(),
  needsBootstrap: z.boolean().optional(),
  runnerToken: z.string().optional(),
  apiUrl: z.string().optional(),
  wsUrl: z.string().optional(),
})

/** Zod schema validating compute-layer coordinates returned by a `SandboxProvider`. */
export const providerAcquireResultSchema = z.object({
  externalId: z.string().min(1),
  instanceName: z.string().min(1),
  sshHost: z.string().nullable().optional(),
  sshPort: z.number().int().positive().nullable().optional(),
  sshUser: z.string().nullable().optional(),
  hostPublicKey: z.string().nullable().optional(),
  proxyCommand: z.string().optional(),
  attachCommand: z.string().optional(),
  status: z.enum(['ready', 'bootstrapping']),
})

/** Zod schema validating provider release payloads. */
export const providerReleaseInputSchema = z.object({
  externalId: z.string().min(1),
})

/** Compute-layer input sent to a `SandboxProvider` when acquiring a persistent user workstation. */
export type ProviderAcquireInput = {
  readonly orgId: string
  readonly orgSlug: string
  readonly workspaceKey: string
  readonly userId: string
  readonly instanceName: string
  readonly mergedMiseToml: string
  readonly fnoxToml: string | null
  readonly muxBackend: MuxBackend
  readonly muxSession: string
  readonly flowRunId?: string
  readonly needsBootstrap?: boolean
  readonly runnerToken?: string
  readonly apiUrl?: string
  readonly wsUrl?: string
}

/** Compute-layer coordinates returned by a `SandboxProvider` (SSH fields optional for outbound-only providers). */
export type ProviderAcquireResult = {
  readonly externalId: string
  readonly instanceName: string
  readonly sshHost?: string | null
  readonly sshPort?: number | null
  readonly sshUser?: string | null
  readonly hostPublicKey?: string | null
  readonly proxyCommand?: string
  readonly attachCommand?: string
  readonly status: 'ready' | 'bootstrapping'
}

/** Declarative remote compute provider contract (zero-fork across `ssh-pool`, `webhook`, `script`, and `gce`). */
export interface SandboxProvider {
  readonly kind: SandboxProviderKind
  acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult>
  status(externalId: string): Promise<'ready' | 'stopped' | 'missing'>
  release(externalId: string): Promise<void>
}

/** Declarative specification passed to `defineSandboxProvider`. */
export type SandboxProviderDefinition<TOptions> = {
  readonly kind: SandboxProviderKind
  readonly create: (options: TOptions) => Omit<SandboxProvider, 'kind'>
}

/** Callable factory produced by `defineSandboxProvider`. */
export type SandboxProviderFactory<TOptions> = ((options: TOptions) => SandboxProvider) & {
  readonly kind: SandboxProviderKind
}

// API -------------------------------------------------------------------------
/** Define a Vite-style `SandboxProvider` factory with normalized `muxSession` and bound `kind`. */
export function defineSandboxProvider<TOptions>(
  spec: SandboxProviderDefinition<TOptions>,
): SandboxProviderFactory<TOptions> {
  const factory = ((options: TOptions): SandboxProvider => {
    const impl = spec.create(options)
    return {
      kind: spec.kind,
      acquire(input: ProviderAcquireInput) {
        return impl.acquire({
          ...input,
          muxSession: sanitizeMuxSessionName(input.muxSession),
        })
      },
      status(externalId: string) {
        return impl.status(externalId)
      },
      release(externalId: string) {
        return impl.release(externalId)
      },
    }
  }) as SandboxProviderFactory<TOptions>
  Object.defineProperty(factory, 'kind', { value: spec.kind, enumerable: true })
  return factory
}

/** Compute a `sha256=<hex>` HMAC signature over raw request bytes using `secret`. */
export function signSandboxProviderPayload(rawBody: string | Uint8Array, secret: string): string {
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex')
  return `sha256=${digest}`
}

/** Verify an `x-difflab-signature` header against raw request bytes in constant time. */
export function verifySandboxProviderSignature(
  rawBody: string | Uint8Array,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!secret) return true
  const provided = signatureHeader?.trim()
  if (!provided) return false
  const expected = signSandboxProviderPayload(rawBody, secret)
  const expectedBuf = Buffer.from(expected, 'utf8')
  const providedBuf = Buffer.from(provided, 'utf8')
  if (expectedBuf.length !== providedBuf.length) return false
  return timingSafeEqual(expectedBuf, providedBuf)
}
