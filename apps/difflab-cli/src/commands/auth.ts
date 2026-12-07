import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  DEFAULT_DIFFLAB_API_URL,
  deleteStoredCredentials,
  resolveDifflabPaths,
  writeStoredCredentials,
} from 'difflab-config'
import { openUrlInBrowser } from 'utils/processx'
import { DifflabError } from '../errors.js'

// Constants -------------------------------------------------------------------
const DEFAULT_LOGIN_TIMEOUT_MS = 120_000
const CALLBACK_PATH = '/callback'

const SUCCESS_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Difflab CLI Signed In</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #0b0d10; color: #f4f5f7; }
      main { max-width: 28rem; padding: 2rem; border: 1px solid #262b33; border-radius: 0.75rem; background: #14181f; text-align: center; }
      h1 { font-size: 1.125rem; margin: 0 0 0.5rem; }
      p { font-size: 0.875rem; color: #9aa4b2; margin: 0; }
    </style>
  </head>
  <body>
    <main>
      <h1>Signed in to Difflab</h1>
      <p>Your CLI session has been saved. You can close this browser tab.</p>
    </main>
  </body>
</html>`

const ERROR_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Difflab CLI Login Failed</title>
  </head>
  <body>
    <p>Authentication callback was invalid. Return to your terminal and run <code>difflab login</code> again.</p>
  </body>
</html>`

// Types -----------------------------------------------------------------------
/** Options for `runDifflabLogin`. */
export type LoginCommandOptions = {
  readonly home?: string
  readonly url?: string
  readonly open?: boolean
  readonly timeoutMs?: number
  readonly env?: NodeJS.ProcessEnv
  readonly write: (message: string) => void
}

/** Options for `runDifflabLogout`. */
export type LogoutCommandOptions = {
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly write: (message: string) => void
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
/** Authenticate the CLI via browser-based OIDC handoff and store credentials in `~/.difflab/credentials.json` (`0600`). */
export async function runDifflabLogin(options: LoginCommandOptions): Promise<void> {
  const env = options.env ?? process.env
  const apiUrl = normalizeApiUrl(
    options.url?.trim() || env.DIFFLAB_API_URL?.trim() || DEFAULT_DIFFLAB_API_URL,
  )
  const paths = resolveDifflabPaths(options.home, env)
  const state = randomBytes(24).toString('hex')
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS

  const loopback = await startLoopbackCallbackServer(state, timeoutMs)
  try {
    const loginUrl = new URL('/cli/login', `${apiUrl}/`)
    loginUrl.searchParams.set('callback', loopback.callbackUrl)
    loginUrl.searchParams.set('state', state)

    options.write(`Opening browser to log in to ${apiUrl}...`)
    options.write(`Login URL: ${loginUrl.toString()}`)

    if (options.open !== false && env.DIFFLAB_NO_BROWSER !== '1') {
      openUrlInBrowser(loginUrl.toString())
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

    const identity = payload.email || payload.name || null
    const orgLabel = payload.handle || payload.organizationId || null
    const identityPart = identity ? ` as ${identity}` : ''
    const orgPart = orgLabel ? ` (${orgLabel})` : ''
    options.write(`Logged in to ${apiUrl}${identityPart}${orgPart}.`)
  } finally {
    await loopback.close()
  }
}

/** Clear stored CLI session credentials from `~/.difflab/credentials.json`. */
export async function runDifflabLogout(options: LogoutCommandOptions): Promise<void> {
  const env = options.env ?? process.env
  const paths = resolveDifflabPaths(options.home, env)
  const removed = await deleteStoredCredentials(paths.root)
  if (removed) {
    options.write(`Logged out (removed ${paths.credentials}).`)
  } else {
    options.write('Already logged out (no stored credentials found).')
  }
}

// Helpers ---------------------------------------------------------------------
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
