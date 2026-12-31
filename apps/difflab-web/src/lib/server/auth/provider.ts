import { timingSafeEqual } from 'node:crypto'
import type { AuthProviderKind, DifflabConfig } from 'difflab-config'
import { OidcUnverifiedEmailLinkError } from 'difflab-db'
import { DifflabWebAuthError } from '../../../errors.js'
import { getWebRuntime } from '../runtime.js'
import { verifyCliSessionToken } from './cli-jwt.js'
import { createOidcAuthProvider, type BetterAuthInstance } from './oidc.js'
import {
  resolveRunnerJwtSecret,
  verifyJobSyncToken,
  verifySandboxRunnerToken,
  type VerifiedJobSyncClaims,
  type VerifiedSandboxRunnerClaims,
} from './runner-jwt.js'

// Constants -------------------------------------------------------------------
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const RUNNER_RUNTIME_ROUTE_REGEX =
  /^\/api\/sandboxes\/runners\/(?:ws|stream|register|jobs\/[^/]+\/(?:start|heartbeat|complete|fail)|[^/]+\/(?:heartbeat|claim|disconnect))$/i
const WORKSPACE_SYNC_ROUTE_REGEX = /^\/api\/workspaces\/([^/]+)(?:\/sync(?:\/|$)|\/?$)/i

// Types -----------------------------------------------------------------------
/** Authenticated caller identity attached to SvelteKit `event.locals`. */
export type AuthenticatedSession = {
  readonly userId: string | null
  readonly oidcIssuer?: string | null
  readonly oidcSub?: string | null
  readonly emailVerified?: boolean
  readonly email?: string | null
  readonly name?: string | null
  readonly organizationId: string
  readonly via: 'loopback' | 'bearer' | 'session'
  readonly runnerScope?: VerifiedSandboxRunnerClaims | null
  readonly jobSyncScope?: VerifiedJobSyncClaims | null
}

/** Pluggable server authentication provider for local, token, and generic OIDC modes. */
export type AuthProvider = {
  readonly kind: AuthProviderKind
  readonly betterAuth?: BetterAuthInstance
  resolveRequest(request: Request): Promise<AuthenticatedSession | null>
}

// API -------------------------------------------------------------------------
/** Create the configured `AuthProvider` (`local`, `token`, or generic `oidc`). */
export function createAuthProvider(config: DifflabConfig): AuthProvider {
  const runnerSecret = resolveRunnerJwtSecret(
    process.env,
    config.oidc?.sessionSecret ?? config.apiToken,
  )
  if (config.authProvider === 'local') {
    return createLocalAuthProvider(runnerSecret)
  }
  if (config.authProvider === 'oidc') {
    if (!config.oidc) {
      throw new DifflabWebAuthError('OIDC configuration missing for oidc auth provider', 500)
    }
    const oidcConfig = config.oidc
    const oidcProvider = createOidcAuthProvider(oidcConfig)
    return {
      ...oidcProvider,
      async resolveRequest(request: Request): Promise<AuthenticatedSession | null> {
        const scoped = await resolveScopedJwtSession(request, runnerSecret)
        if (scoped) return scoped
        const bearer = resolveBearerToken(request, config.apiToken)
        if (bearer) return bearer
        const cliSession = await resolveCliJwtSession(request, oidcConfig.sessionSecret)
        if (cliSession) {
          return await enrichOidcSession(request, cliSession, config)
        }
        const session = await oidcProvider.resolveRequest(request)
        if (!session) return null
        return await enrichOidcSession(request, session, config)
      },
    }
  }
  return createTokenAuthProvider(config.apiToken, runnerSecret)
}

// Helpers ---------------------------------------------------------------------
function createLocalAuthProvider(runnerSecret: string): AuthProvider {
  return {
    kind: 'local',
    async resolveRequest(request: Request): Promise<AuthenticatedSession | null> {
      const scoped = await resolveScopedJwtSession(request, runnerSecret)
      if (scoped) return scoped
      const host = new URL(request.url).hostname.toLowerCase()
      if (!LOOPBACK_HOSTS.has(host)) return null
      return {
        userId: null,
        email: null,
        name: 'Local Developer',
        organizationId: 'local',
        via: 'loopback',
      }
    },
  }
}

function createTokenAuthProvider(apiToken?: string, runnerSecret = ''): AuthProvider {
  return {
    kind: 'token',
    async resolveRequest(request: Request): Promise<AuthenticatedSession | null> {
      const scoped = await resolveScopedJwtSession(request, runnerSecret)
      if (scoped) return scoped
      return resolveBearerToken(request, apiToken)
    },
  }
}

async function resolveScopedJwtSession(
  request: Request,
  secret: string,
): Promise<AuthenticatedSession | null> {
  const header = request.headers.get('authorization')
  if (!header?.startsWith('Bearer ')) return null
  const presented = header.slice('Bearer '.length).trim()
  if (!presented) return null

  const pathname = new URL(request.url).pathname
  const runnerClaims = await verifySandboxRunnerToken(presented, secret)
  if (runnerClaims) {
    if (!RUNNER_RUNTIME_ROUTE_REGEX.test(pathname)) {
      throw new DifflabWebAuthError(
        'Sandbox runner token is restricted strictly to runner runtime endpoints under /api/sandboxes/runners/*',
        403,
      )
    }
    return {
      userId: runnerClaims.userId,
      email: null,
      name: `sandbox:${runnerClaims.sandboxId}`,
      organizationId: runnerClaims.organizationId,
      via: 'bearer',
      runnerScope: runnerClaims,
    }
  }

  const syncClaims = await verifyJobSyncToken(presented, secret)
  if (syncClaims) {
    const isListWorkspacesPath =
      request.method.toUpperCase() === 'GET' && /^\/api\/workspaces\/?$/i.test(pathname)
    const match = WORKSPACE_SYNC_ROUTE_REGEX.exec(pathname)
    const targetWorkspaceKey = match?.[1] ? decodeURIComponent(match[1]).toUpperCase() : ''
    const isSyncPath = /^\/api\/workspaces\/[^/]+\/sync(?:\/|$)/i.test(pathname)
    const isReadWorkspacePath = request.method.toUpperCase() === 'GET' && !isSyncPath
    if (
      !isListWorkspacesPath &&
      (!match ||
        targetWorkspaceKey !== syncClaims.workspaceKey ||
        (!isSyncPath && !isReadWorkspacePath))
    ) {
      throw new DifflabWebAuthError(
        `Job sync token is restricted strictly to GET /api/workspaces, GET /api/workspaces/${syncClaims.workspaceKey}, and /api/workspaces/${syncClaims.workspaceKey}/sync/*`,
        403,
      )
    }
    return {
      userId: syncClaims.userId,
      email: null,
      name: null,
      organizationId: syncClaims.organizationId,
      via: 'bearer',
      jobSyncScope: syncClaims,
    }
  }

  return null
}

function resolveBearerToken(request: Request, expectedToken?: string): AuthenticatedSession | null {
  if (!expectedToken) return null
  const header = request.headers.get('authorization')
  if (!header?.startsWith('Bearer ')) return null
  const presented = header.slice('Bearer '.length).trim()
  if (!constantTimeEquals(presented, expectedToken)) return null
  const organizationId =
    request.headers.get('x-difflab-org')?.trim() ||
    request.headers.get('x-difflab-workspace')?.trim()
  if (!organizationId || organizationId.length > 64) {
    throw new DifflabWebAuthError('Missing or invalid x-difflab-org header', 400)
  }
  const userId = request.headers.get('x-difflab-user')?.trim() || null
  return {
    userId,
    email: null,
    name: null,
    organizationId,
    via: 'bearer',
  }
}

async function resolveCliJwtSession(
  request: Request,
  sessionSecret: string,
): Promise<AuthenticatedSession | null> {
  const header = request.headers.get('authorization')
  if (!header?.startsWith('Bearer ')) return null
  const presented = header.slice('Bearer '.length).trim()
  if (!presented) return null
  const claims = await verifyCliSessionToken(presented, sessionSecret)
  if (!claims) return null
  return {
    userId: claims.userId,
    email: claims.email,
    name: claims.name,
    organizationId: claims.organizationId,
    via: 'session',
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

async function enrichOidcSession(
  request: Request,
  session: AuthenticatedSession,
  config: DifflabConfig,
): Promise<AuthenticatedSession> {
  if (config.mode !== 'cloud' || !config.databaseUrl) return session
  const runtime = getWebRuntime()
  if (runtime.config.mode !== 'cloud' || !runtime.config.databaseUrl) return session
  const db = await runtime.getDb()
  let userId = session.userId

  if (session.oidcIssuer && session.oidcSub) {
    try {
      const user = await db.users.resolveOrProvisionOidcUser({
        oidcIssuer: session.oidcIssuer,
        oidcSub: session.oidcSub,
        email: session.email ?? null,
        emailVerified: session.emailVerified === true,
        displayName: session.name?.trim() || session.email || null,
      })
      userId = user.id
    } catch (error) {
      if (error instanceof OidcUnverifiedEmailLinkError) {
        throw new DifflabWebAuthError(error.message, 403)
      }
      throw error
    }
  }

  const requestedOrg = request.headers.get('x-difflab-org')?.trim()
  if (!requestedOrg) {
    return { ...session, userId }
  }
  if (!userId) {
    throw new DifflabWebAuthError('Forbidden organization access', 403)
  }
  const org =
    (await db.organizations.getOrganizationById(requestedOrg)) ??
    (await db.organizations.getOrganizationBySlug(requestedOrg))
  if (!org) {
    throw new DifflabWebAuthError('Forbidden organization access', 403)
  }
  const role = await db.organizations.getMemberRole(org.id, userId)
  if (!role) {
    throw new DifflabWebAuthError('Forbidden organization access', 403)
  }
  return { ...session, userId, organizationId: org.id }
}
