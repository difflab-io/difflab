import type { AuthenticatedSession } from './index.js'
import { signCliSessionToken } from './index.js'

// Constants -------------------------------------------------------------------
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])
const MAX_STATE_LENGTH = 256

// Types -----------------------------------------------------------------------
/** Minimal organization shape needed during CLI browser login resolution. */
export type CliLoginOrganization = {
  readonly id: string
  readonly slug: string
  readonly kind: 'personal' | 'org'
}

/** Page data rendered by `/cli/login` when not immediately redirecting. */
export type CliLoginPageData =
  | {
      readonly status: 'error'
      readonly errorMessage: string
      readonly returnTo: null
    }
  | {
      readonly status: 'unauthenticated'
      readonly errorMessage: string | null
      readonly returnTo: string
    }

/** Outcome returned by `resolveCliLogin`. */
export type CliLoginResolution =
  | { readonly kind: 'page'; readonly data: CliLoginPageData }
  | { readonly kind: 'redirect'; readonly location: string }

/** Dependencies and request inputs for `resolveCliLogin`. */
export type ResolveCliLoginInput = {
  readonly mode: 'local' | 'cloud'
  readonly authProvider: string
  readonly session: AuthenticatedSession | null
  readonly url: URL
  readonly oidcSessionSecret: string | null
  readonly listOrganizationsForUser: (userId: string) => Promise<readonly CliLoginOrganization[]>
}

// API -------------------------------------------------------------------------
/** Validate a loopback `http://127.0.0.1:<port>/...` or `http://localhost:<port>/...` callback URL. */
export function parseLoopbackCallback(raw: string): URL | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:') return null
    if (!ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null
    if (!parsed.port) return null
    return parsed
  } catch {
    return null
  }
}

/** Validate an internal same-origin `returnTo` path (rejecting protocol-relative and external URLs). */
export function sanitizeReturnTo(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null
  }
  return trimmed
}

/**
 * Resolve a `/cli/login` request: validate loopback callback + state, require OIDC login,
 * redirect cloud users without any organization through personal-handle onboarding (`/?returnTo=...`),
 * and mint a signed CLI session JWT once a valid organization exists.
 */
export async function resolveCliLogin(input: ResolveCliLoginInput): Promise<CliLoginResolution> {
  const { mode, authProvider, session, url, oidcSessionSecret, listOrganizationsForUser } = input
  const rawCallback = url.searchParams.get('callback')?.trim() ?? ''
  const state = url.searchParams.get('state')?.trim() ?? ''
  const authError = url.searchParams.get('error')?.trim() || null

  const callbackUrl = parseLoopbackCallback(rawCallback)
  if (!callbackUrl) {
    return {
      kind: 'page',
      data: {
        status: 'error',
        errorMessage:
          'Invalid CLI callback URL. Run `difflab login` from your terminal to start a loopback login session.',
        returnTo: null,
      },
    }
  }
  if (!state || state.length > MAX_STATE_LENGTH) {
    return {
      kind: 'page',
      data: {
        status: 'error',
        errorMessage: 'Missing or invalid login state parameter. Re-run `difflab login`.',
        returnTo: null,
      },
    }
  }

  if (authProvider !== 'oidc' || !oidcSessionSecret) {
    return {
      kind: 'page',
      data: {
        status: 'error',
        errorMessage:
          'Browser CLI login requires OIDC authentication (DIFFLAB_AUTH_PROVIDER=oidc).',
        returnTo: null,
      },
    }
  }

  const cleanReturn = new URL('/cli/login', url.origin)
  cleanReturn.searchParams.set('callback', callbackUrl.toString())
  cleanReturn.searchParams.set('state', state)
  const cleanReturnPath = `${cleanReturn.pathname}${cleanReturn.search}`

  if (!session) {
    return {
      kind: 'page',
      data: {
        status: 'unauthenticated',
        errorMessage: authError ? `Authentication failed: ${authError}` : null,
        returnTo: cleanReturnPath,
      },
    }
  }

  let organizationId = session.organizationId
  let handle: string | null = null

  if (mode === 'cloud') {
    if (!session.userId) {
      return {
        kind: 'page',
        data: {
          status: 'error',
          errorMessage: 'Authenticated session is missing a user identity.',
          returnTo: null,
        },
      }
    }
    const orgs = await listOrganizationsForUser(session.userId)
    const primary = orgs.find((org) => org.kind === 'personal') ?? orgs[0] ?? null
    if (!primary) {
      const onboardingUrl = new URL('/', url.origin)
      onboardingUrl.searchParams.set('returnTo', cleanReturnPath)
      return {
        kind: 'redirect',
        location: `${onboardingUrl.pathname}${onboardingUrl.search}`,
      }
    }
    organizationId = primary.id
    handle = primary.slug
  }

  const subject = session.userId ?? session.email
  if (!subject) {
    return {
      kind: 'page',
      data: {
        status: 'error',
        errorMessage: 'Authenticated session is missing a user identity.',
        returnTo: null,
      },
    }
  }

  const signed = await signCliSessionToken(
    {
      userId: subject,
      organizationId,
      email: session.email,
      name: session.name,
    },
    oidcSessionSecret,
  )

  const target = new URL(callbackUrl.toString())
  target.searchParams.set('token', signed.token)
  target.searchParams.set('expiresAt', signed.expiresAt)
  target.searchParams.set('state', state)
  target.searchParams.set('organizationId', organizationId)
  if (handle) target.searchParams.set('handle', handle)
  if (session.email) target.searchParams.set('email', session.email)
  if (session.name) target.searchParams.set('name', session.name)

  return { kind: 'redirect', location: target.toString() }
}
