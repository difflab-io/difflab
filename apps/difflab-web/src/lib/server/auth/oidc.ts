import { betterAuth } from 'better-auth'
import { genericOAuth } from 'better-auth/plugins'
import type { OidcAuthConfig } from 'difflab-config'
import type { AuthenticatedSession, AuthProvider } from './provider.js'

// Constants -------------------------------------------------------------------
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7

// Types -----------------------------------------------------------------------
/** Configured Better Auth instance for stateless OIDC cookie sessions. */
export type BetterAuthInstance = ReturnType<typeof createBetterAuth>

// API -------------------------------------------------------------------------
/** Create a Better Auth instance configured for stateless JWE cookies and generic OIDC discovery. */
export function createBetterAuth(config: OidcAuthConfig) {
  const normalizedConfigIssuer = normalizeIssuer(config.issuerUrl)
  const discoveryUrl = `${normalizedConfigIssuer}/.well-known/openid-configuration`
  return betterAuth({
    basePath: '/api/auth',
    secret: config.sessionSecret,
    onAPIError: {
      errorURL: '/',
    },
    trustedOrigins: (request) => {
      if (!request) return []
      const url = new URL(request.url)
      const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
      const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
      if (proto) url.protocol = `${proto}:`
      if (host) url.host = host
      return [url.origin]
    },
    user: {
      additionalFields: {
        oidcIssuer: {
          type: 'string',
          required: false,
        },
        oidcSub: {
          type: 'string',
          required: false,
        },
        oidcEmailVerified: {
          type: 'boolean',
          required: false,
        },
      },
    },
    session: {
      expiresIn: SESSION_MAX_AGE_SECONDS,
      cookieCache: {
        enabled: true,
        maxAge: SESSION_MAX_AGE_SECONDS,
        strategy: 'jwe',
        refreshCache: true,
      },
    },
    account: {
      storeStateStrategy: 'cookie',
      storeAccountCookie: false,
    },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: 'oidc',
            discoveryUrl,
            clientId: config.clientId,
            clientSecret: config.clientSecret,
            scopes: ['openid', 'profile', 'email'],
            pkce: true,
            requireIdTokenVerification: true,
            mapProfileToUser: (profile) => {
              const rawIss =
                typeof profile.iss === 'string' && profile.iss.trim() ? profile.iss : null
              const emailVerified =
                profile.email_verified === true ||
                profile.email_verified === 'true' ||
                profile.emailVerified === true
              return {
                oidcIssuer: normalizeIssuer(rawIss ?? normalizedConfigIssuer),
                oidcSub: typeof profile.sub === 'string' ? profile.sub : String(profile.sub ?? ''),
                oidcEmailVerified: emailVerified,
                emailVerified,
              }
            },
          },
        ],
      }),
    ],
  })
}

/** Create a generic OpenID Connect `AuthProvider` backed by Better Auth in stateless JWE cookie mode. */
export function createOidcAuthProvider(config: OidcAuthConfig): AuthProvider {
  const normalizedConfigIssuer = normalizeIssuer(config.issuerUrl)
  const auth = createBetterAuth(config)
  return {
    kind: 'oidc',
    betterAuth: auth,
    async resolveRequest(request: Request): Promise<AuthenticatedSession | null> {
      const session = await auth.api.getSession({ headers: request.headers })
      if (!session?.user) return null
      const user = session.user as {
        id: string
        email?: string | null
        name?: string | null
        emailVerified?: boolean
        oidcIssuer?: unknown
        oidcSub?: unknown
        oidcEmailVerified?: unknown
      }
      const oidcIssuer =
        typeof user.oidcIssuer === 'string' && user.oidcIssuer.trim()
          ? normalizeIssuer(user.oidcIssuer)
          : normalizedConfigIssuer
      const oidcSub =
        typeof user.oidcSub === 'string' && user.oidcSub.trim() ? user.oidcSub.trim() : null
      const emailVerified = user.oidcEmailVerified === true || user.emailVerified === true
      return {
        userId: null,
        oidcIssuer,
        oidcSub,
        emailVerified,
        email: user.email ?? null,
        name: user.name ?? null,
        organizationId: 'default',
        via: 'session',
      }
    },
  }
}

// Helpers ---------------------------------------------------------------------
function normalizeIssuer(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}
