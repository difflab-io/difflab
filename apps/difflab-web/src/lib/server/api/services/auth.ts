import type { Context } from 'hono'
import { DifflabWebAuthError } from '../../../../errors.js'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import type { ApiEnv } from '../types.js'

// API -------------------------------------------------------------------------
/** Service responsible for resolving and reading authenticated API caller sessions. */
export class AuthService {
  async resolveSession(request: Request): Promise<AuthenticatedSession | null> {
    return await getWebRuntime().authProvider.resolveRequest(request)
  }

  getSession(c: Context<ApiEnv>): AuthenticatedSession | null {
    return c.get('session') ?? null
  }

  requireSession(c: Context<ApiEnv>): AuthenticatedSession {
    const session = this.getSession(c)
    if (!session) {
      throw new DifflabWebAuthError('Missing or invalid Bearer token', 401)
    }
    return session
  }
}
