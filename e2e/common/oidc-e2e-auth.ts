import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { createDifflabClient, type DifflabClient } from 'difflab-client-ts'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'

// Constants -------------------------------------------------------------------
const DEFAULT_AUTH_TIMEOUT_MS = 120_000
const CALLBACK_PATH = '/callback'
const DEFAULT_WORKSPACE_KEY = 'E2E'
const DEFAULT_WORKSPACE_NAME = 'Difflab E2E'
const DEFAULT_REPO_URL = 'https://github.com/difflab-io/difflab-e2e'

// Types -----------------------------------------------------------------------
/** Minimal fetch signature for injectable remote API tests. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** Stored CLI credentials persisted as mode-0600 `credentials.json`. */
export type StoredCliCredentials = {
  readonly apiUrl: string
  readonly token: string
  readonly organizationId?: string
  readonly handle?: string
  readonly email?: string
  readonly name?: string
  readonly expiresAt?: string
}

/** Cookie shape stored inside Playwright `storageState.json`. */
export type StorageStateCookie = {
  readonly name: string
  readonly value: string
  readonly domain: string
  readonly path: string
  readonly expires: number
}

/** Options for provider-agnostic headless OIDC loopback login via `/cli/login`. */
export type AuthenticateViaCliLoopbackOptions = {
  readonly baseUrl: string
  readonly storeDir: string
  readonly handle: string
  readonly expectedEmail?: string
  readonly displayName?: string
  readonly requestHeaders?: Readonly<Record<string, string>>
  readonly beforeNavigate?: (context: BrowserContext, page: Page) => Promise<void>
  readonly completeIdpLogin: (page: Page) => Promise<void>
  readonly force?: boolean
  readonly timeoutMs?: number
  readonly homeDir?: string
  readonly log?: (line: string) => void
}

/** Verified session artifacts written by `authenticateViaCliLoopback`. */
export type AuthenticatedCliSession = {
  readonly handle: string
  readonly email: string | null
  readonly apiUrl: string
  readonly storeDir: string
  readonly credentialsPath: string
  readonly storageStatePath: string
  readonly credentials: StoredCliCredentials
  readonly reused: boolean
}

/** Options for ensuring an E2E workspace exists on a remote Difflab server. */
export type EnsureRemoteWorkspaceOptions = {
  readonly apiUrl: string
  readonly token: string
  readonly handle: string
  readonly workspaceKey?: string
  readonly workspaceName?: string
  readonly repoUrl?: string
  readonly requestHeaders?: Readonly<Record<string, string>>
  readonly allowedHandles?: ReadonlySet<string>
  readonly fetchImpl?: FetchLike
}

/** Options for cleaning up temporary E2E runners (and optional webhooks) on a remote server. */
export type CleanupRemoteRunnersOptions = {
  readonly apiUrl: string
  readonly token: string
  readonly handle: string
  readonly requestHeaders?: Readonly<Record<string, string>>
  readonly allowedHandles?: ReadonlySet<string>
  readonly removeWebhooks?: boolean
  readonly fetchImpl?: FetchLike
}

/** Summary of resources deleted by `cleanupRemoteRunners`. */
export type RemoteCleanupSummary = {
  readonly handle: string
  readonly deletedRunnerIds: readonly string[]
  readonly deletedWebhookIds: readonly string[]
}

type LoopbackPayload = {
  readonly token: string
  readonly expiresAt?: string
  readonly organizationId?: string
  readonly handle?: string
  readonly email?: string
  readonly name?: string
}

// API -------------------------------------------------------------------------
/** Assert `candidate` is strictly outside `$HOME/.difflab` before reading or writing E2E credentials. */
export function assertIsolatedStorePath(candidate: string, homeDir: string = homedir()): void {
  const trimmed = candidate.trim()
  if (!trimmed) {
    throw new Error('Isolated E2E store path must not be empty.')
  }
  const realHome = safeRealpath(homeDir)
  const realGlobal = safeRealpath(join(realHome, '.difflab'))
  const realCandidate = safeRealpath(trimmed)
  if (
    realCandidate === '/' ||
    realCandidate === realHome ||
    realCandidate === realGlobal ||
    realCandidate.startsWith(`${realGlobal}/`)
  ) {
    throw new Error(
      `Refusing to write E2E credentials into global store or unsafe path: ${realCandidate}`,
    )
  }
}

/**
 * Authenticate a headless Playwright session against any OIDC-backed Difflab deployment
 * via the generic `/cli/login` loopback handoff. Callers supply `completeIdpLogin(page)`
 * for their identity provider (Dex, Keycloak, Okta, Auth0, etc.) and receive mode-0600
 * `credentials.json` + Playwright `storageState.json` inside an isolated store.
 */
export async function authenticateViaCliLoopback(
  options: AuthenticateViaCliLoopbackOptions,
): Promise<AuthenticatedCliSession> {
  const apiUrl = options.baseUrl.trim().replace(/\/+$/, '')
  const targetOrigin = new URL(apiUrl).origin
  const storeDir = resolve(options.storeDir)
  const log = options.log ?? ((line: string) => console.log(line))

  assertIsolatedStorePath(storeDir, options.homeDir)
  await mkdir(storeDir, { recursive: true, mode: 0o700 })

  const credentialsPath = join(storeDir, 'credentials.json')
  const storageStatePath = join(storeDir, 'storageState.json')

  if (!options.force) {
    const existing = await tryReuseExistingSession({
      apiUrl,
      credentialsPath,
      storageStatePath,
      expectedHandle: options.handle,
      expectedEmail: options.expectedEmail,
      requestHeaders: options.requestHeaders,
    })
    if (existing) {
      log(`Reused isolated session for ${options.handle} in ${storeDir}.`)
      return {
        handle: existing.handle ?? options.handle,
        email: existing.email ?? options.expectedEmail ?? null,
        apiUrl,
        storeDir,
        credentialsPath,
        storageStatePath,
        credentials: existing,
        reused: true,
      }
    }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS
  const state = randomBytes(24).toString('hex')
  const loopback = await startLoopbackServer(state, timeoutMs + 90_000)
  const browser = await launchHeadlessChromium()

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await context.newPage()

    if (options.beforeNavigate) {
      await options.beforeNavigate(context, page)
    }

    const callbackPromise = loopback.waitForCallback()
    const loginUrl = new URL('/cli/login', `${apiUrl}/`)
    loginUrl.searchParams.set('callback', loopback.callbackUrl)
    loginUrl.searchParams.set('state', state)

    log(`Signing in ${options.handle} against ${apiUrl}...`)
    await page.goto(loginUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 60_000 })

    await options.completeIdpLogin(page)

    const payload = await waitForLoopbackAfterAuth({
      page,
      targetOrigin,
      loginUrl: loginUrl.toString(),
      handle: options.handle,
      callbackPromise,
      timeoutMs,
    })

    const resolvedHandle = payload.handle?.trim() || options.handle
    const resolvedEmail = payload.email || options.expectedEmail
    const resolvedName = payload.name || options.displayName
    const credentials: StoredCliCredentials = {
      apiUrl,
      token: payload.token,
      ...(payload.organizationId ? { organizationId: payload.organizationId } : {}),
      handle: resolvedHandle,
      ...(resolvedEmail ? { email: resolvedEmail } : {}),
      ...(resolvedName ? { name: resolvedName } : {}),
      ...(payload.expiresAt ? { expiresAt: payload.expiresAt } : {}),
    }

    await writeSecureJson(credentialsPath, credentials)
    await context.storageState({ path: storageStatePath })
    await chmod(storageStatePath, 0o600)
    await context.close()

    await verifyAuthenticatedHealth({
      apiUrl,
      token: credentials.token,
      requestHeaders: options.requestHeaders,
    })

    log(`Saved isolated credentials and storageState for ${resolvedHandle}.`)
    return {
      handle: resolvedHandle,
      email: credentials.email ?? null,
      apiUrl,
      storeDir,
      credentialsPath,
      storageStatePath,
      credentials,
      reused: false,
    }
  } finally {
    await browser.close().catch(() => undefined)
    await loopback.close().catch(() => undefined)
  }
}

/** Build an HTTP `Cookie` header from Playwright `storageState.json` scoped to `targetUrl`. */
export async function buildCookieHeaderFromStorageState(
  storageStatePath: string,
  targetUrl: string,
): Promise<string> {
  const raw = await readFile(storageStatePath, 'utf8')
  const state = JSON.parse(raw) as { cookies?: StorageStateCookie[] }
  const parsedTarget = new URL(targetUrl)
  const host = parsedTarget.hostname.toLowerCase()
  const nowSec = Date.now() / 1000

  const pairs = (state.cookies ?? [])
    .filter((cookie) => {
      if (!cookie.name || !cookie.domain) return false
      if (cookie.expires > 0 && cookie.expires < nowSec) return false
      const domain = cookie.domain.replace(/^\./, '').toLowerCase()
      return host === domain || host.endsWith(`.${domain}`)
    })
    .map((cookie) => `${cookie.name}=${cookie.value}`)

  return pairs.join('; ')
}

/** Ensure an E2E workspace exists and is linked to the configured repository on a remote server. */
export async function ensureRemoteWorkspace(options: EnsureRemoteWorkspaceOptions): Promise<void> {
  assertAllowedHandle(options.handle, options.allowedHandles)
  const workspaceKey = (options.workspaceKey ?? DEFAULT_WORKSPACE_KEY).trim().toUpperCase()
  const workspaceName = options.workspaceName?.trim() || DEFAULT_WORKSPACE_NAME
  const repoUrl = options.repoUrl?.trim() || DEFAULT_REPO_URL
  const client = createRemoteApiClient({
    apiUrl: options.apiUrl,
    token: options.token,
    organizationId: options.handle,
    requestHeaders: options.requestHeaders,
    fetchImpl: options.fetchImpl,
  })

  const existing = await client.raw.GET('/api/workspaces/{key}', {
    params: { path: { key: workspaceKey } },
  })
  if (existing.response.ok && existing.data) {
    const normalizedRepo = normalizeRepoUrl(repoUrl)
    const alreadyLinked = existing.data.workspace.gitRemotes.some(
      (remote) => normalizeRepoUrl(remote.remoteUrl) === normalizedRepo,
    )
    if (!alreadyLinked) {
      const linked = await client.raw.POST('/api/workspaces/{key}/repositories', {
        params: { path: { key: workspaceKey } },
        body: { remoteUrl: repoUrl },
      })
      if (!linked.response.ok && linked.response.status !== 409) {
        throw new Error(
          `Failed to link ${repoUrl} to workspace ${workspaceKey} (HTTP ${linked.response.status}).`,
        )
      }
    }
    return
  }

  const created = await client.raw.POST('/api/workspaces', {
    body: {
      key: workspaceKey,
      name: workspaceName,
      visibility: 'private',
      repositoryUrls: [repoUrl],
    },
  })
  if (!created.response.ok && created.response.status !== 409) {
    throw new Error(
      `Failed to create workspace ${workspaceKey} for ${options.handle} (HTTP ${created.response.status}).`,
    )
  }
}

/** Delete temporary E2E runners (and optional webhook trigger rules) owned by `handle` on a remote server. */
export async function cleanupRemoteRunners(
  options: CleanupRemoteRunnersOptions,
): Promise<RemoteCleanupSummary> {
  assertAllowedHandle(options.handle, options.allowedHandles)
  const client = createRemoteApiClient({
    apiUrl: options.apiUrl,
    token: options.token,
    organizationId: options.handle,
    requestHeaders: options.requestHeaders,
    fetchImpl: options.fetchImpl,
  })

  const deletedRunnerIds: string[] = []
  const overviewRes = await client.raw.GET('/api/sandboxes/overview')
  if (overviewRes.response.ok && overviewRes.data) {
    for (const machine of overviewRes.data.connectedWorkstations) {
      const runnerId = machine.runnerId || machine.id
      if (!runnerId) continue
      const delRes = await client.raw.DELETE('/api/sandboxes/runners/{runnerId}', {
        params: { path: { runnerId } },
      })
      if (delRes.response.ok || delRes.response.status === 404) {
        deletedRunnerIds.push(runnerId)
      }
    }
  }

  const deletedWebhookIds: string[] = []
  if (options.removeWebhooks) {
    const listedRes = await client.raw.GET('/api/webhooks/integrations')
    if (listedRes.response.ok && listedRes.data) {
      for (const entry of listedRes.data.integrations) {
        for (const rule of entry.rules) {
          const delRuleRes = await client.raw.DELETE(
            '/api/webhooks/integrations/{id}/rules/{ruleId}',
            { params: { path: { id: entry.integration.id, ruleId: rule.id } } },
          )
          if (delRuleRes.response.ok || delRuleRes.response.status === 404) {
            deletedWebhookIds.push(rule.id)
          }
        }
      }
    }
  }

  return {
    handle: options.handle,
    deletedRunnerIds,
    deletedWebhookIds,
  }
}

// Helpers ---------------------------------------------------------------------
function createRemoteApiClient(options: {
  readonly apiUrl: string
  readonly token: string
  readonly organizationId?: string
  readonly requestHeaders?: Readonly<Record<string, string>>
  readonly fetchImpl?: FetchLike
}): DifflabClient {
  const baseFetch = options.fetchImpl ?? fetch
  const extraHeaders = options.requestHeaders
  return createDifflabClient(
    {
      mode: 'remote',
      apiUrl: options.apiUrl.replace(/\/+$/, ''),
      token: options.token,
      ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    },
    {
      fetch: (request: Request) => {
        if (!extraHeaders || Object.keys(extraHeaders).length === 0) {
          return baseFetch(request)
        }
        const headers = new Headers(request.headers)
        for (const [key, value] of Object.entries(extraHeaders)) {
          if (!headers.has(key)) headers.set(key, value)
        }
        return baseFetch(new Request(request, { headers }))
      },
    },
  )
}

function assertAllowedHandle(handle: string, allowedHandles?: ReadonlySet<string>): void {
  if (!allowedHandles) return
  const normalized = handle.trim().toLowerCase()
  if (!allowedHandles.has(normalized)) {
    throw new Error(
      `Refusing to mutate non-allowlisted handle "${handle}". Allowed handles: ${[...allowedHandles].join(', ')}.`,
    )
  }
}

function normalizeRepoUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
}

async function waitForLoopbackAfterAuth(options: {
  readonly page: Page
  readonly targetOrigin: string
  readonly loginUrl: string
  readonly handle: string
  readonly callbackPromise: Promise<LoopbackPayload>
  readonly timeoutMs: number
}): Promise<LoopbackPayload> {
  const { page, targetOrigin, loginUrl, handle, callbackPromise, timeoutMs } = options
  const deadline = Date.now() + timeoutMs
  const state: { payload: LoopbackPayload | null; error: Error | null } = {
    payload: null,
    error: null,
  }
  let claimedOnboarding = false
  let retriedCliLogin = false

  void callbackPromise
    .then((payload) => {
      state.payload = payload
    })
    .catch((err) => {
      state.error = err instanceof Error ? err : new Error(String(err))
    })

  while (Date.now() < deadline) {
    if (state.payload) return state.payload
    if (state.error) {
      const diag = await describeSafePageDiagnostics(page)
      throw new Error(`${state.error.message} (${diag})`)
    }

    const currentUrl = page.url()
    if (currentUrl.startsWith(targetOrigin)) {
      const onboardingCard = page.getByTestId('onboarding-claim-handle')
      const isOnboardingVisible = await onboardingCard.isVisible().catch(() => false)
      if (isOnboardingVisible && !claimedOnboarding) {
        claimedOnboarding = true
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined)
        const handleInput = onboardingCard.locator('input').first()
        await handleInput.waitFor({ state: 'visible', timeout: 10_000 })
        await page.waitForTimeout(400)
        await handleInput.fill('')
        await handleInput.fill(handle)
        const claimResponsePromise = page
          .waitForResponse(
            (res) =>
              res.url().includes('/api/users/me/personal-account') &&
              res.request().method() === 'POST',
            { timeout: 15_000 },
          )
          .catch(() => null)
        await onboardingCard.getByRole('button', { name: /continue/i }).click()
        const claimRes = await claimResponsePromise
        if (claimRes && !claimRes.ok()) {
          const errText = await claimRes.text().catch(() => '')
          throw new Error(
            `Personal handle onboarding failed for ${handle} (HTTP ${claimRes.status()}): ${errText.slice(0, 200)}`,
          )
        }
        await page.waitForTimeout(1_000)
        continue
      }

      const parsed = new URL(currentUrl)
      if (
        !isOnboardingVisible &&
        parsed.pathname !== '/cli/login' &&
        !parsed.pathname.startsWith('/api/auth/') &&
        !retriedCliLogin
      ) {
        retriedCliLogin = true
        await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
        continue
      }
    }

    await new Promise((resolveSleep) => setTimeout(resolveSleep, 300))
  }

  const diag = await describeSafePageDiagnostics(page)
  throw new Error(`Timed out waiting for Difflab /cli/login loopback callback (${diag}).`)
}

async function describeSafePageDiagnostics(page: Page): Promise<string> {
  try {
    const parsed = new URL(page.url())
    const errParam = parsed.searchParams.get('error')
    const hasOnboarding = await page
      .getByTestId('onboarding-claim-handle')
      .isVisible()
      .catch(() => false)
    const heading = await page
      .locator('h1, h2, [role="alert"]')
      .first()
      .innerText()
      .catch(() => '')
    const parts = [`last page: ${parsed.origin}${parsed.pathname}`]
    if (errParam) parts.push(`error=${errParam}`)
    if (hasOnboarding) parts.push('onboarding=visible')
    if (heading.trim()) parts.push(`heading=${JSON.stringify(heading.trim().slice(0, 120))}`)
    return parts.join(', ')
  } catch {
    return 'last page: unknown'
  }
}

async function tryReuseExistingSession(options: {
  readonly apiUrl: string
  readonly credentialsPath: string
  readonly storageStatePath: string
  readonly expectedHandle: string
  readonly expectedEmail?: string
  readonly requestHeaders?: Readonly<Record<string, string>>
}): Promise<StoredCliCredentials | null> {
  if (!existsSync(options.credentialsPath) || !existsSync(options.storageStatePath)) {
    return null
  }
  let stored: StoredCliCredentials
  try {
    stored = JSON.parse(await readFile(options.credentialsPath, 'utf8')) as StoredCliCredentials
  } catch {
    return null
  }
  if (!stored.token || stored.apiUrl.replace(/\/+$/, '') !== options.apiUrl) {
    return null
  }
  if (stored.handle && stored.handle.toLowerCase() !== options.expectedHandle.toLowerCase()) {
    return null
  }
  if (stored.expiresAt && Date.parse(stored.expiresAt) - Date.now() < 5 * 60_000) {
    return null
  }
  try {
    const health = await verifyAuthenticatedHealth({
      apiUrl: options.apiUrl,
      token: stored.token,
      requestHeaders: options.requestHeaders,
    })
    if (
      options.expectedEmail &&
      health.email &&
      health.email.toLowerCase() !== options.expectedEmail.toLowerCase()
    ) {
      return null
    }
    return stored
  } catch {
    return null
  }
}

async function verifyAuthenticatedHealth(options: {
  readonly apiUrl: string
  readonly token: string
  readonly requestHeaders?: Readonly<Record<string, string>>
}): Promise<{ readonly userId?: string; readonly email?: string }> {
  const client = createRemoteApiClient({
    apiUrl: options.apiUrl,
    token: options.token,
    requestHeaders: options.requestHeaders,
  })
  const { data, response } = await client.raw.GET('/api/health')
  if (!response.ok) {
    throw new Error(
      `Authenticated health check failed against ${options.apiUrl}/api/health (HTTP ${response.status}).`,
    )
  }
  if (!data?.ok || !data.auth?.authenticated) {
    throw new Error(`CLI session token did not authenticate against ${options.apiUrl}/api/health.`)
  }
  return {
    userId: data.auth.user?.id ?? undefined,
    email: data.auth.user?.email ?? undefined,
  }
}

async function writeSecureJson(filePath: string, data: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  await chmod(filePath, 0o600)
}

async function startLoopbackServer(
  expectedState: string,
  timeoutMs: number,
): Promise<{
  readonly callbackUrl: string
  waitForCallback(): Promise<LoopbackPayload>
  close(): Promise<void>
}> {
  let resolveCallback: ((payload: LoopbackPayload) => void) | null = null
  let rejectCallback: ((error: Error) => void) | null = null
  let settled = false

  const callbackPromise = new Promise<LoopbackPayload>((resolvePromise, rejectPromise) => {
    resolveCallback = resolvePromise
    rejectCallback = rejectPromise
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
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Invalid callback state or missing token')
      if (!settled) {
        settled = true
        rejectCallback?.(new Error('Invalid CLI login callback (state mismatch or missing token).'))
      }
      return
    }

    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><body>OK</body></html>')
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

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address() as AddressInfo
  const callbackUrl = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true
      rejectCallback?.(
        new Error(
          `Timed out waiting for Difflab /cli/login loopback callback after ${Math.round(timeoutMs / 1000)}s.`,
        ),
      )
    }
  }, timeoutMs)

  return {
    callbackUrl,
    waitForCallback: () => callbackPromise,
    close: async () => {
      clearTimeout(timer)
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

async function launchHeadlessChromium(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true })
  } catch {
    return await chromium.launch({ headless: true, channel: 'chrome' })
  }
}

function safeRealpath(pathStr: string): string {
  const abs = resolve(pathStr)
  let current = abs
  const tail: string[] = []
  while (true) {
    try {
      const resolved = realpathSync(current)
      return tail.length > 0 ? join(resolved, ...tail.reverse()) : resolved
    } catch {
      const parent = resolve(current, '..')
      if (parent === current) return abs
      tail.push(basename(current))
      current = parent
    }
  }
}
