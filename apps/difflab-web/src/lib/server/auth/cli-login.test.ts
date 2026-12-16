import { describe, expect, it } from 'bun:test'
import { resolveCliLogin, sanitizeReturnTo } from './cli-login.js'
import { verifyCliSessionToken } from './index.js'

// Constants -------------------------------------------------------------------
const SESSION_SECRET = 'test-session-secret-at-least-32-bytes'
const LOOPBACK_CALLBACK = 'http://127.0.0.1:43210/callback'
const LOGIN_STATE = 'state-abc-123'

// Tests -----------------------------------------------------------------------
describe('given /cli/login resolution in cloud OIDC mode', () => {
  const loginUrl = new URL(
    `https://preview.difflab.io/cli/login?callback=${encodeURIComponent(LOOPBACK_CALLBACK)}&state=${LOGIN_STATE}`,
  )

  it('when the authenticated user has no organizations yet, then it redirects to personal-handle onboarding with returnTo instead of minting a default token', async () => {
    // Act
    const result = await resolveCliLogin({
      mode: 'cloud',
      authProvider: 'oidc',
      session: {
        userId: 'user-1',
        organizationId: 'default',
        email: 'alice@example.com',
        name: 'Alice',
        via: 'session',
      },
      url: loginUrl,
      oidcSessionSecret: SESSION_SECRET,
      listOrganizationsForUser: async () => [],
    })

    // Assert
    expect(result.kind).toBe('redirect')
    if (result.kind !== 'redirect') return
    const parsed = new URL(result.location, 'https://preview.difflab.io')
    expect(parsed.pathname).toBe('/')
    expect(parsed.searchParams.get('returnTo')).toBe(
      `/cli/login?callback=${encodeURIComponent(LOOPBACK_CALLBACK)}&state=${LOGIN_STATE}`,
    )
    expect(result.location).not.toContain('token=')
  })

  it('when the user has claimed a personal handle, then it mints a CLI token bound to that organization and handle', async () => {
    // Act
    const result = await resolveCliLogin({
      mode: 'cloud',
      authProvider: 'oidc',
      session: {
        userId: 'user-1',
        organizationId: 'default',
        email: 'alice@example.com',
        name: 'Alice',
        via: 'session',
      },
      url: loginUrl,
      oidcSessionSecret: SESSION_SECRET,
      listOrganizationsForUser: async () => [
        { id: 'org-personal-uuid', slug: 'alice', kind: 'personal' },
      ],
    })

    // Assert
    expect(result.kind).toBe('redirect')
    if (result.kind !== 'redirect') return
    const target = new URL(result.location)
    expect(target.origin + target.pathname).toBe(LOOPBACK_CALLBACK)
    expect(target.searchParams.get('state')).toBe(LOGIN_STATE)
    expect(target.searchParams.get('organizationId')).toBe('org-personal-uuid')
    expect(target.searchParams.get('handle')).toBe('alice')

    const token = target.searchParams.get('token')
    expect(token).toBeTruthy()
    const verified = await verifyCliSessionToken(token!, SESSION_SECRET)
    expect(verified?.organizationId).toBe('org-personal-uuid')
    expect(verified?.userId).toBe('user-1')
  })
})

describe('given returnTo sanitization on the onboarding route', () => {
  it('accepts same-origin relative paths and rejects external or protocol-relative URLs', () => {
    expect(sanitizeReturnTo('/cli/login?callback=http%3A%2F%2F127.0.0.1%3A9999&state=ok')).toBe(
      '/cli/login?callback=http%3A%2F%2F127.0.0.1%3A9999&state=ok',
    )
    expect(sanitizeReturnTo('https://evil.example/steal')).toBeNull()
    expect(sanitizeReturnTo('//evil.example/steal')).toBeNull()
    expect(sanitizeReturnTo('/\\evil.example')).toBeNull()
    expect(sanitizeReturnTo(null)).toBeNull()
  })
})
