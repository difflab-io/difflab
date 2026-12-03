import type { AuthenticatedSession } from '../auth/index.js'

// Types -----------------------------------------------------------------------
/** Hono environment bindings shared across `/api/*` middleware and routes. */
export type ApiEnv = {
  Variables: {
    session: AuthenticatedSession | null
    apiVersion: string
  }
}
