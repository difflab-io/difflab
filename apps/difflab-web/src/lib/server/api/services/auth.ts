import type { Context } from 'hono'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { DifflabWebAuthError } from '../../../../errors.js'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import type { ApiEnv } from '../types.js'

// Types -----------------------------------------------------------------------
/** Injectable configuration for `AuthService`. */
export type AuthServiceOptions = {
  logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Service responsible for resolving and reading authenticated API caller sessions. */
export class AuthService {
  private readonly logger: ILogLayer

  constructor(options: AuthServiceOptions = {}) {
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'auth'])
  }

  async resolveSession(request: Request): Promise<AuthenticatedSession | null> {
    const session = await getWebRuntime().authProvider.resolveRequest(request)
    this.logger
      .withMetadata({
        authenticated: session !== null,
        via: session?.via ?? null,
        organization: session?.organizationId ?? null,
      })
      .debug('api.auth.resolved')
    return session
  }

  getSession(c: Context<ApiEnv>): AuthenticatedSession | null {
    return c.get('session') ?? null
  }

  requireSession(c: Context<ApiEnv>): AuthenticatedSession {
    const session = this.getSession(c)
    if (!session) {
      this.logger.withMetadata({ path: c.req.path }).debug('api.auth.unauthorized')
      throw new DifflabWebAuthError('Missing or invalid Bearer token', 401)
    }
    return session
  }
}
