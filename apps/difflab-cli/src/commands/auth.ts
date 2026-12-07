import type { ILogLayer } from 'utils/logx'
import { createCliContext, type CliContext } from '../context.js'

// Types -----------------------------------------------------------------------
/** Options for `runDifflabLogin`. */
export type LoginCommandOptions = {
  readonly home?: string
  readonly url?: string
  readonly open?: boolean
  readonly timeoutMs?: number
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: ILogLayer
  readonly context?: CliContext
  readonly write: (message: string) => void
}

/** Options for `runDifflabLogout`. */
export type LogoutCommandOptions = {
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: ILogLayer
  readonly context?: CliContext
  readonly write: (message: string) => void
}

// API -------------------------------------------------------------------------
/** Authenticate the CLI via browser-based OIDC handoff and store credentials in `~/.difflab/credentials.json` (`0600`). */
export async function runDifflabLogin(options: LoginCommandOptions): Promise<void> {
  const ctx =
    options.context ??
    createCliContext({ home: options.home, env: options.env, logger: options.logger })
  const result = await ctx.auth.login({
    url: options.url,
    open: options.open,
    timeoutMs: options.timeoutMs,
    onLoginUrl: ({ apiUrl, loginUrl }) => {
      options.write(`Opening browser to log in to ${apiUrl}...`)
      options.write(`Login URL: ${loginUrl}`)
    },
  })

  const identityPart = result.identity ? ` as ${result.identity}` : ''
  const orgPart = result.orgLabel ? ` (${result.orgLabel})` : ''
  options.write(`Logged in to ${result.apiUrl}${identityPart}${orgPart}.`)
}

/** Clear stored CLI session credentials from `~/.difflab/credentials.json`. */
export async function runDifflabLogout(options: LogoutCommandOptions): Promise<void> {
  const ctx =
    options.context ??
    createCliContext({ home: options.home, env: options.env, logger: options.logger })
  const result = await ctx.auth.logout()
  if (result.removed) {
    options.write(`Logged out (removed ${result.credentialsPath}).`)
  } else {
    options.write('Already logged out (no stored credentials found).')
  }
}
