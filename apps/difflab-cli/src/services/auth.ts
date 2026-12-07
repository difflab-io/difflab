import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  DEFAULT_DIFFLAB_API_URL,
  deleteStoredCredentials,
  resolveDifflabPaths,
  writeStoredCredentials,
} from 'difflab-config'
import { createAppLogger } from 'utils/logx'
import { openUrlInBrowser } from 'utils/processx'
import { DifflabError } from '../errors.js'

// Constants -------------------------------------------------------------------
const DEFAULT_LOGIN_TIMEOUT_MS = 120_000
const CALLBACK_PATH = '/callback'

const HELICAL_CALLBACK_CSS = `
  :root {
    --background: #ffffff;
    --foreground: #09090b;
    --card: #ffffff;
    --border: #e4e4e7;
    --muted-foreground: #71717a;
    --primary: #18181b;
    --destructive: #dc2626;
    --radius: 0.5rem;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --background: #09090b;
      --foreground: #fafafa;
      --card: #09090b;
      --border: #27272a;
      --muted-foreground: #a1a1aa;
      --primary: #fafafa;
      --destructive: #ef4444;
    }
  }
  * { box-sizing: border-box; }
  body {
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
    display: grid;
    place-items: center;
    min-height: 100vh;
    margin: 0;
    padding: 1.5rem;
    background: var(--background);
    color: var(--foreground);
    -webkit-font-smoothing: antialiased;
  }
  main {
    width: 100%;
    max-width: 24rem;
    padding: 1.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--card);
    box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    font-size: 0.75rem;
    font-weight: 500;
    padding: 0.125rem 0.5rem;
    border-radius: 9999px;
    border: 1px solid var(--border);
    color: var(--muted-foreground);
    margin-bottom: 0.75rem;
  }
  .badge.error {
    color: var(--destructive);
    border-color: color-mix(in srgb, var(--destructive) 35%, transparent);
  }
  h1 { font-size: 1rem; font-weight: 600; margin: 0 0 0.375rem; letter-spacing: -0.01em; }
  p { font-size: 0.875rem; line-height: 1.5; color: var(--muted-foreground); margin: 0; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8125rem; color: var(--foreground); }
`

const SUCCESS_HTML = renderCallbackPage({
  title: 'Difflab CLI Signed In',
  badge: 'Difflab CLI',
  heading: 'Signed in to Difflab',
  body: 'Your CLI session has been saved. You can close this browser tab.',
})

const ERROR_HTML = renderCallbackPage({
  title: 'Difflab CLI Login Failed',
  badge: 'Authentication Error',
  heading: 'Login callback failed',
  body: 'Authentication callback was invalid. Return to your terminal and run <code>difflab login</code> again.',
  isError: true,
})

// Types -----------------------------------------------------------------------
/** Logger interface injected into `AuthService`. */
export type AuthLogger = {
  info(message: string): void
  warn(message: string): void
}

/** Dependencies for `AuthService`. */
export type AuthServiceOptions = {
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: AuthLogger
  readonly openBrowser?: (url: string) => void
}

/** Input options for `AuthService.login`. */
export type AuthLoginInput = {
  readonly url?: string
  readonly open?: boolean
  readonly timeoutMs?: number
  readonly onLoginUrl?: (info: { apiUrl: string; loginUrl: string }) => void
}

/** Structured result returned by `AuthService.login`. */
export type AuthLoginResult = {
  readonly apiUrl: string
  readonly identity: string | null
  readonly orgLabel: string | null
  readonly credentialsPath: string
}

/** Structured result returned by `AuthService.logout`. */
export type AuthLogoutResult = {
  readonly removed: boolean
  readonly credentialsPath: string
}

type CallbackPayload = {
  readonly token: string
  readonly expiresAt?: string
  readonly organizationId?: string
  readonly handle?: string
  readonly email?: string
  readonly name?: string
}

// API -------------------------------------------------------------------------
/** Service encapsulating browser OIDC CLI login handoff and local credential persistence. */
export class AuthService {
  private readonly home?: string
  private readonly env: NodeJS.ProcessEnv
  private readonly logger: AuthLogger
  private readonly openBrowser: (url: string) => void

  /** Construct an `AuthService` with injected environment, browser opener, and logger. */
  constructor(options: AuthServiceOptions = {}) {
    this.home = options.home
    this.env = options.env ?? process.env
    this.logger = options.logger ?? createAppLogger('difflab-cli.auth')
    this.openBrowser = options.openBrowser ?? openUrlInBrowser
  }

  /** Create an `AuthService` instance with explicit options. */
  static withOptions(options: AuthServiceOptions = {}): AuthService {
    return new AuthService(options)
  }

  /** Authenticate via loopback OIDC handoff and persist `~/.difflab/credentials.json` (`0600`). */
  async login(input: AuthLoginInput = {}): Promise<AuthLoginResult> {
    const apiUrl = normalizeApiUrl(
      input.url?.trim() || this.env.DIFFLAB_API_URL?.trim() || DEFAULT_DIFFLAB_API_URL,
    )
    const paths = resolveDifflabPaths(this.home, this.env)
    const state = randomBytes(24).toString('hex')
    const timeoutMs = input.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS

    const loopback = await startLoopbackCallbackServer(state, timeoutMs)
    try {
      const loginUrl = new URL('/cli/login', `${apiUrl}/`)
      loginUrl.searchParams.set('callback', loopback.callbackUrl)
      loginUrl.searchParams.set('state', state)

      this.logger.info(`Starting CLI browser login against ${apiUrl}`)
      input.onLoginUrl?.({ apiUrl, loginUrl: loginUrl.toString() })

      if (input.open !== false && this.env.DIFFLAB_NO_BROWSER !== '1') {
        this.openBrowser(loginUrl.toString())
      }

      const payload = await loopback.waitForCallback()
      await writeStoredCredentials(paths.root, {
        apiUrl,
        token: payload.token,
        ...(payload.organizationId ? { organizationId: payload.organizationId } : {}),
        ...(payload.handle ? { handle: payload.handle } : {}),
        ...(payload.email ? { email: payload.email } : {}),
        ...(payload.name ? { name: payload.name } : {}),
        ...(payload.expiresAt ? { expiresAt: payload.expiresAt } : {}),
      })

      this.logger.info(`Saved CLI credentials to ${paths.credentials}`)
      return {
        apiUrl,
        identity: payload.email || payload.name || null,
        orgLabel: payload.handle || payload.organizationId || null,
        credentialsPath: paths.credentials,
      }
    } finally {
      await loopback.close()
    }
  }

  /** Remove stored CLI session credentials from `~/.difflab/credentials.json`. */
  async logout(): Promise<AuthLogoutResult> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const removed = await deleteStoredCredentials(paths.root)
    this.logger.info(
      removed
        ? `Removed CLI credentials at ${paths.credentials}`
        : 'No stored CLI credentials found during logout',
    )
    return { removed, credentialsPath: paths.credentials }
  }
}

// Helpers ---------------------------------------------------------------------
function renderCallbackPage(options: {
  title: string
  badge: string
  heading: string
  body: string
  isError?: boolean
}): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${options.title}</title>
    <style>${HELICAL_CALLBACK_CSS}</style>
  </head>
  <body>
    <main>
      <div class="badge${options.isError ? ' error' : ''}">${options.badge}</div>
      <h1>${options.heading}</h1>
      <p>${options.body}</p>
    </main>
  </body>
</html>`
}

function normalizeApiUrl(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch (error) {
    throw new DifflabError(`Invalid --url "${raw}": expected an http:// or https:// URL.`, {
      cause: error,
    })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DifflabError(`Invalid --url "${raw}": expected an http:// or https:// URL.`)
  }
  return parsed.toString().replace(/\/+$/, '')
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

async function startLoopbackCallbackServer(
  expectedState: string,
  timeoutMs: number,
): Promise<{
  readonly callbackUrl: string
  waitForCallback(): Promise<CallbackPayload>
  close(): Promise<void>
}> {
  let resolveCallback: ((payload: CallbackPayload) => void) | null = null
  let rejectCallback: ((error: Error) => void) | null = null
  let settled = false

  const callbackPromise = new Promise<CallbackPayload>((resolve, reject) => {
    resolveCallback = resolve
    rejectCallback = reject
  })

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || reqUrl.pathname !== CALLBACK_PATH) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }

    const receivedState = reqUrl.searchParams.get('state')?.trim() ?? ''
    const token = reqUrl.searchParams.get('token')?.trim() ?? ''
    if (!receivedState || !constantTimeEquals(receivedState, expectedState) || !token) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
      res.end(ERROR_HTML)
      if (!settled) {
        settled = true
        rejectCallback?.(
          new DifflabError('Invalid login callback (state mismatch or missing token).'),
        )
      }
      return
    }

    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(SUCCESS_HTML)

    if (!settled) {
      settled = true
      resolveCallback?.({
        token,
        expiresAt: reqUrl.searchParams.get('expiresAt')?.trim() || undefined,
        organizationId: reqUrl.searchParams.get('organizationId')?.trim() || undefined,
        handle: reqUrl.searchParams.get('handle')?.trim() || undefined,
        email: reqUrl.searchParams.get('email')?.trim() || undefined,
        name: reqUrl.searchParams.get('name')?.trim() || undefined,
      })
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo
  const callbackUrl = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true
      rejectCallback?.(
        new DifflabError(
          `Timed out waiting for browser login after ${Math.round(timeoutMs / 1000)}s.`,
        ),
      )
    }
  }, timeoutMs)

  return {
    callbackUrl,
    waitForCallback: () => callbackPromise,
    close: async () => {
      clearTimeout(timer)
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
