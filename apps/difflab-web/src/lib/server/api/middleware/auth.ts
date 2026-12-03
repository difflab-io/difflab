import type { Context, MiddlewareHandler, Next } from 'hono'
import type { AuthService } from '../services/auth.js'
import type { ApiEnv } from '../types.js'

// API -------------------------------------------------------------------------
/** Create middleware that resolves the caller session through `AuthService`. */
export function createAuthMiddleware(authService: AuthService): MiddlewareHandler<ApiEnv> {
  return async function authMiddleware(c: Context<ApiEnv>, next: Next): Promise<void> {
    const session = await authService.resolveSession(c.req.raw)
    c.set('session', session)
    await next()
  }
}

/** Create middleware that enforces an authenticated session on protected routes. */
export function createRequireAuthMiddleware(authService: AuthService): MiddlewareHandler<ApiEnv> {
  return async function requireAuthMiddleware(c: Context<ApiEnv>, next: Next): Promise<void> {
    authService.requireSession(c)
    await next()
  }
}
