import { redirect } from '@sveltejs/kit'
import { signCliSessionToken } from '$lib/server/auth/index.js'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { PageServerLoad } from './$types.js'

// Constants -------------------------------------------------------------------
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])
const MAX_STATE_LENGTH = 256

// Types -----------------------------------------------------------------------
type CliLoginPageData =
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

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ locals, url }): Promise<CliLoginPageData> => {
  const rawCallback = url.searchParams.get('callback')?.trim() ?? ''
  const state = url.searchParams.get('state')?.trim() ?? ''
  const authError = url.searchParams.get('error')?.trim() || null

  const callbackUrl = parseLoopbackCallback(rawCallback)
  if (!callbackUrl) {
    return {
      status: 'error',
      errorMessage:
        'Invalid CLI callback URL. Run `difflab login` from your terminal to start a loopback login session.',
      returnTo: null,
    }
  }
  if (!state || state.length > MAX_STATE_LENGTH) {
    return {
      status: 'error',
      errorMessage: 'Missing or invalid login state parameter. Re-run `difflab login`.',
      returnTo: null,
    }
  }

  const runtime = getWebRuntime()
  if (locals.authProvider !== 'oidc' || !runtime.config.oidc) {
    return {
      status: 'error',
      errorMessage: 'Browser CLI login requires OIDC authentication (DIFFLAB_AUTH_PROVIDER=oidc).',
      returnTo: null,
    }
  }

  if (!locals.session) {
    const cleanReturn = new URL('/cli/login', url.origin)
    cleanReturn.searchParams.set('callback', callbackUrl.toString())
    cleanReturn.searchParams.set('state', state)
    return {
      status: 'unauthenticated',
      errorMessage: authError ? `Authentication failed: ${authError}` : null,
      returnTo: `${cleanReturn.pathname}${cleanReturn.search}`,
    }
  }

  let organizationId = locals.session.organizationId
  let handle: string | null = null

  if (locals.mode === 'cloud' && locals.session.userId) {
    const db = await runtime.getDb()
    const orgs = await db.organizations.listOrganizationsForUser(locals.session.userId)
    const primary = orgs.find((org) => org.kind === 'personal') ?? orgs[0] ?? null
    if (primary) {
      organizationId = primary.id
      handle = primary.slug
    }
  }

  const subject = locals.session.userId ?? locals.session.email
  if (!subject) {
    return {
      status: 'error',
      errorMessage: 'Authenticated session is missing a user identity.',
      returnTo: null,
    }
  }

  const signed = await signCliSessionToken(
    {
      userId: subject,
      organizationId,
      email: locals.session.email,
      name: locals.session.name,
    },
    runtime.config.oidc.sessionSecret,
  )

  const target = new URL(callbackUrl.toString())
  target.searchParams.set('token', signed.token)
  target.searchParams.set('expiresAt', signed.expiresAt)
  target.searchParams.set('state', state)
  target.searchParams.set('organizationId', organizationId)
  if (handle) target.searchParams.set('handle', handle)
  if (locals.session.email) target.searchParams.set('email', locals.session.email)
  if (locals.session.name) target.searchParams.set('name', locals.session.name)

  throw redirect(302, target.toString())
}

// Helpers ---------------------------------------------------------------------
function parseLoopbackCallback(raw: string): URL | null {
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
