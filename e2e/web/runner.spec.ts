import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { createGitRepository } from '../common/fixtures.js'
import {
  buildCleanEnv,
  CLI_ENTRYPOINT,
  createE2EContext,
  OUTPUTS_ROOT,
  type E2ETestContext,
  type RunningApiServer,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const RUNNER_OUTPUTS = join(OUTPUTS_ROOT, 'runner')
const DEV_ENCRYPTION_KEY = 'difflab-web-e2e-encryption-key-32bytes!'
const TEST_REPO_URL = 'https://github.com/difflab-io/difflab-e2e'

const SELF_HOSTED = {
  url: process.env.E2E_SELF_HOSTED_URL?.trim().replace(/\/+$/, '') ?? '',
  token: process.env.E2E_SELF_HOSTED_TOKEN?.trim() ?? '',
  org: process.env.E2E_SELF_HOSTED_ORG?.trim() ?? '',
  workspace: process.env.E2E_SELF_HOSTED_WORKSPACE?.trim() ?? 'DIFFLAB',
  cookie: process.env.E2E_SELF_HOSTED_COOKIE?.trim() ?? '',
  userId: process.env.E2E_SELF_HOSTED_USER_ID?.trim() ?? '',
  enabled: Boolean(
    process.env.E2E_SELF_HOSTED_URL?.trim() &&
    process.env.E2E_SELF_HOSTED_TOKEN?.trim() &&
    process.env.E2E_SELF_HOSTED_ORG?.trim(),
  ),
}

const HOSTED = {
  url: process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? '',
  wsUrl: process.env.DIFFLAB_RUNNER_WS_URL?.trim() ?? '',
  token: process.env.DIFFLAB_E2E_TOKEN?.trim() ?? '',
  org: process.env.DIFFLAB_E2E_ORG?.trim() ?? '',
  workspace: process.env.DIFFLAB_E2E_WORKSPACE?.trim() ?? 'DIFFLAB',
  cookie:
    process.env.DIFFLAB_E2E_COOKIE?.trim() || process.env.DIFFLAB_E2E_USER1_COOKIE?.trim() || '',
  bypassHeader: process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() ?? '',
  bypassValue: process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim() ?? '',
  gceLive: process.env.DIFFLAB_E2E_GCE_LIVE === '1',
  enabled: Boolean(
    process.env.DIFFLAB_E2E_BASE_URL?.trim() &&
    process.env.DIFFLAB_E2E_TOKEN?.trim() &&
    process.env.DIFFLAB_E2E_ORG?.trim() &&
    process.env.DIFFLAB_E2E_SANDBOX_ENABLED === '1',
  ),
}

// Tests -----------------------------------------------------------------------
describe('given Mode 2: local-only server Sandboxes UI (Playwright)', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'mode-local')
  const screenshotsDir = join(modeDir, 'screenshots')
  const tracesDir = join(modeDir, 'traces')

  let ctx: E2ETestContext
  let server: RunningApiServer
  let browser: Browser
  let browserContext: BrowserContext
  let page: Page
  let daemon: SpawnedDaemon | null = null
  let daemonHome = ''
  let repoDir = ''
  let tmuxSession = ''

  beforeAll(async () => {
    await mkdir(screenshotsDir, { recursive: true })
    await mkdir(tracesDir, { recursive: true })

    ctx = await createE2EContext('web', 'runner', 'mode-local')
    daemonHome = ctx.difflabHome
    repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'difflab-e2e',
      originUrl: TEST_REPO_URL,
    })
    tmuxSession = `difflab-web-e2e-${Date.now().toString(36).slice(-5)}`
    await writeRunnerConfigYaml(daemonHome, {
      mux: 'tmux',
      session: tmuxSession,
      projectsDir: ctx.workspaceDir,
      worktreesDir: join(ctx.rootDir, 'worktrees'),
      repos: { DIFFLAB: repoDir },
    })

    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
    await db.workspaces.createWorkspace('DIFFLAB', 'Difflab', [TEST_REPO_URL])
    await db.close()

    server = await ctx.startApiServer({
      mode: 'local',
      env: {
        DIFFLAB_ENCRYPTION_KEY: DEV_ENCRYPTION_KEY,
        SESSION_SECRET: 'web-runner-e2e-session-secret-32chars',
      },
    })

    browser = await chromium.launch()
    browserContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await browserContext.tracing.start({ screenshots: true, snapshots: true })
    page = await browserContext.newPage()
  }, 45_000)

  afterAll(async () => {
    await daemon?.stop()
    if (tmuxSession) {
      try {
        execFileSync('tmux', ['kill-session', '-t', tmuxSession], { stdio: 'ignore' })
      } catch {
        // Tmux or session may not exist.
      }
    }
    await browserContext?.tracing
      .stop({ path: join(tracesDir, 'mode-local.zip') })
      .catch(() => undefined)
    await browserContext?.close()
    await browser?.close()
    await ctx?.cleanup()
  })

  it('when opening /sid/sandboxes Active tab and driving live runner transitions via Refresh, then online, busy nested running flow, completed, offline, and interrupted states render accurately', async () => {
    // 1. Open Active tab before runner connects
    await page.goto(`${server.serverUrl}/sid/sandboxes`, { waitUntil: 'networkidle' })
    await expect(page.getByTestId('connected-workstations-card').isVisible()).resolves.toBe(true)

    // 2. Start local daemon and click Refresh -> online (0/1)
    daemon = spawnRunnerDaemon({
      apiUrl: server.serverUrl,
      difflabHome: daemonHome,
      cwd: ctx.workspaceDir,
      args: [
        'sandbox',
        'up',
        '--env',
        'local',
        '--url',
        server.serverUrl,
        '--mux',
        'tmux',
        '--max-concurrency',
        '1',
        '--name',
        'Sid MacBook Pro',
      ],
    })

    await waitForCondition(async () => {
      const ov = await fetchJson<{ connectedWorkstations: Array<{ status: string }> }>(
        `${server.serverUrl}/api/sandboxes/overview`,
      )
      return ov.connectedWorkstations.some((w) => w.status === 'online')
    }, 15_000)

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector('text=Sid MacBook Pro', { timeout: 10_000 })

    // 3. Dispatch a job holding slot for ~3.5s -> click Refresh -> 1/1 + nested running flow
    const dispatched = await fetchJson<{ job: { id: string } }>(
      `${server.serverUrl}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceKey: 'DIFFLAB',
          flowName: 'autoreview',
          command: 'sleep 3.5 && echo UI_FLOW_DONE',
        }),
      },
    )

    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${server.serverUrl}/api/sandboxes/dispatch/${dispatched.job.id}`,
      )
      return res.job.status === 'running'
    }, 10_000)

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector(`[data-testid="running-flow-${dispatched.job.id}"]`, {
      timeout: 10_000,
    })
    const busyText = await page.getByTestId('connected-workstations-card').innerText()
    expect(busyText).toContain('1/1')
    expect(busyText).toContain('autoreview')
    expect(busyText).toContain('DIFFLAB')
    expect(await page.getByTestId(`flow-executor-${dispatched.job.id}`).innerText()).toContain(
      'bot',
    )
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-running.png'),
      fullPage: true,
    })

    // 4. Wait for completion -> click Refresh -> back to 0/1
    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${server.serverUrl}/api/sandboxes/dispatch/${dispatched.job.id}`,
      )
      return res.job.status === 'completed'
    }, 15_000)

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="connected-workstations-card"]')
          ?.textContent?.includes('0/1') ?? false,
      undefined,
      { timeout: 10_000 },
    )
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-completed.png'),
      fullPage: true,
    })

    // 4b. Open /sid/DIFFLAB/flows and verify the dispatched flow run + logs rendered in the Flows UI
    const shortId = dispatched.job.id
      .replaceAll(/[^a-zA-Z0-9]/g, '')
      .slice(0, 8)
      .toLowerCase()
    await page.goto(`${server.serverUrl}/sid/DIFFLAB/flows`, { waitUntil: 'networkidle' })
    await page.waitForSelector('text=Flow run: autoreview', { timeout: 10_000 })
    const flowsText = await page.locator('body').innerText()
    expect(flowsText).toContain('Flow run: autoreview')
    expect(flowsText.toLowerCase()).toContain('completed')
    const flowArtifacts = await fetchJson<{
      artifacts: Array<{ slug: string; status: string | null }>
    }>(`${server.serverUrl}/api/workspaces/DIFFLAB/artifacts?kind=flow`)
    expect(flowArtifacts.artifacts.some((a) => a.slug.includes(`autoreview-${shortId}`))).toBe(true)
    await page.screenshot({
      path: join(screenshotsDir, 'flows-after-local-dispatch.png'),
      fullPage: true,
    })
    await page.goto(`${server.serverUrl}/sid/sandboxes`, { waitUntil: 'networkidle' })

    // 5. Stop daemon -> click Refresh -> offline
    await daemon.stop()
    daemon = null
    await sleep(300)
    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="connected-workstations-card"]')
          ?.textContent?.includes('offline') ?? false,
      undefined,
      { timeout: 10_000 },
    )
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-offline.png'),
      fullPage: true,
    })

    // 6. Trigger an interrupted flow and verify Retry button works
    await fetchJson(`${server.serverUrl}/api/sandboxes/policy/local`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        miseToml: '',
        localJobLeaseMs: 1_000,
        localInterruptionPolicy: 'mark-interrupted',
      }),
    })
    const crashHome = join(ctx.rootDir, 'ui-crash-home')
    await mkdir(crashHome, { recursive: true })
    await writeRunnerConfigYaml(crashHome, {
      mux: 'tmux',
      session: tmuxSession,
      projectsDir: ctx.workspaceDir,
      worktreesDir: join(ctx.rootDir, 'ui-crash-worktrees'),
      repos: { DIFFLAB: repoDir },
    })
    const crashDaemon = spawnRunnerDaemon({
      apiUrl: server.serverUrl,
      difflabHome: crashHome,
      cwd: ctx.workspaceDir,
      args: [
        'sandbox',
        'up',
        '--env',
        'local',
        '--url',
        server.serverUrl,
        '--mux',
        'tmux',
        '--max-concurrency',
        '1',
        '--name',
        'Interrupted Laptop',
      ],
    })
    await waitForCondition(async () => {
      const ov = await fetchJson<{
        connectedWorkstations: Array<{ displayName: string; status: string }>
      }>(`${server.serverUrl}/api/sandboxes/overview`)
      return ov.connectedWorkstations.some(
        (w) => w.displayName === 'Interrupted Laptop' && w.status === 'online',
      )
    }, 10_000)

    const interruptedDispatch = await fetchJson<{ job: { id: string } }>(
      `${server.serverUrl}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceKey: 'DIFFLAB',
          flowName: 'autoaddress',
          executionTarget: 'local',
          command: 'sleep 30',
        }),
      },
    )
    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${server.serverUrl}/api/sandboxes/dispatch/${interruptedDispatch.job.id}`,
      )
      return res.job.status === 'running' || res.job.status === 'claimed'
    }, 10_000)
    crashDaemon.killHard()
    await sleep(1_500)

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector(`[data-testid="unassigned-job-${interruptedDispatch.job.id}"]`, {
      timeout: 10_000,
    })
    const interruptedCardText = await page
      .getByTestId(`unassigned-job-${interruptedDispatch.job.id}`)
      .innerText()
    expect(interruptedCardText).toContain('interrupted')
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-interrupted.png'),
      fullPage: true,
    })

    // Click Retry on the interrupted flow
    await page
      .getByTestId(`unassigned-job-${interruptedDispatch.job.id}`)
      .getByRole('button', { name: 'Retry', exact: true })
      .click()
    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${server.serverUrl}/api/sandboxes/dispatch/${interruptedDispatch.job.id}`,
      )
      return res.job.status === 'queued'
    }, 10_000)
  }, 60_000)

  it('when saving Sandbox Config and testing Webhooks, then policy and verified_ping persist across reload', async () => {
    await page.goto(`${server.serverUrl}/sid/sandboxes?tab=config`, { waitUntil: 'networkidle' })
    await expect(page.getByTestId('workstation-config-card').isVisible()).resolves.toBe(true)

    // Edit mise.toml, default remote harness, and interruption policy
    await page.getByTestId('sandbox-mise-toml').fill('node = "22"\nbun = "1.4.2"')
    await page.getByTestId('remote-harness-select').selectOption('claude')
    await page.getByTestId('local-interruption-policy-select').selectOption('failover-remote')
    await page.getByTestId('sandbox-save-config').click()
    await page.waitForSelector('text=Saved organization sandbox configuration.', {
      timeout: 10_000,
    })
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-config.png'),
      fullPage: true,
    })

    // Reload and verify sandbox config persistence
    await page.reload({ waitUntil: 'networkidle' })
    expect(await page.getByTestId('sandbox-mise-toml').inputValue()).toContain('bun = "1.4.2"')
    expect(await page.getByTestId('remote-harness-select').inputValue()).toBe('claude')
    expect(await page.getByTestId('local-interruption-policy-select').inputValue()).toBe(
      'failover-remote',
    )

    // Navigate to top-level Webhooks feature, add a GitHub listener, and trigger Test ping
    await page.goto(`${server.serverUrl}/sid/webhooks`, { waitUntil: 'networkidle' })
    await expect(page.getByTestId('webhook-listeners-card').isVisible()).resolves.toBe(true)
    await page.getByRole('button', { name: 'Add listener' }).click()
    await page.waitForSelector('text=Save this signing secret now', { timeout: 10_000 })
    await page.getByRole('button', { name: 'Test ping' }).first().click()
    await page.waitForSelector('text=Verified', { timeout: 10_000 })
    await page.waitForSelector('text=verified_ping', { timeout: 10_000 })

    await page.screenshot({
      path: join(screenshotsDir, 'webhooks-listeners.png'),
      fullPage: true,
    })

    // Reload Webhooks and verify persistence
    await page.reload({ waitUntil: 'networkidle' })
    expect(await page.getByTestId('webhook-listeners-card').innerText()).toContain('Verified')
  }, 45_000)
})

const describeSelfHosted = SELF_HOSTED.enabled ? describe : describe.skip

describeSelfHosted('given Mode 1: Docker self-hosted Sandboxes UI (Playwright)', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'mode-docker')
  const screenshotsDir = join(modeDir, 'screenshots')
  const tracesDir = join(modeDir, 'traces')

  let ctx: E2ETestContext
  let browser: Browser
  let browserContext: BrowserContext
  let page: Page
  let localDaemon: SpawnedDaemon | null = null
  let remoteDaemon: SpawnedDaemon | null = null

  const authHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${SELF_HOSTED.token}`,
    ...(SELF_HOSTED.userId ? { 'x-difflab-user': SELF_HOSTED.userId } : {}),
    ...extra,
  })

  beforeAll(async () => {
    await mkdir(screenshotsDir, { recursive: true })
    await mkdir(tracesDir, { recursive: true })
    ctx = await createE2EContext('web', 'runner', 'mode-docker')

    browser = await chromium.launch()
    browserContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      extraHTTPHeaders: authHeaders(SELF_HOSTED.cookie ? { cookie: SELF_HOSTED.cookie } : {}),
    })
    await browserContext.tracing.start({ screenshots: true, snapshots: true })
    page = await browserContext.newPage()

    const minted = await fetchJson<{ token: string }>(
      `${SELF_HOSTED.url}/api/sandboxes/runners/token`,
      {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ orgSlug: SELF_HOSTED.org, sandboxId: 'docker-ui-sandbox' }),
      },
    )

    const localHome = join(ctx.rootDir, 'local-home')
    const remoteHome = join(ctx.rootDir, 'remote-home')
    await mkdir(localHome, { recursive: true })
    await mkdir(remoteHome, { recursive: true })

    remoteDaemon = spawnRunnerDaemon({
      apiUrl: SELF_HOSTED.url,
      difflabHome: remoteHome,
      cwd: ctx.workspaceDir,
      extraEnv: { DIFFLAB_RUNNER_TOKEN: minted.token, DIFFLAB_WORKSTATION: '1' },
      args: [
        'sandbox',
        'up',
        '--env',
        'remote',
        '--org',
        SELF_HOSTED.org,
        '--url',
        SELF_HOSTED.url,
        '--sandbox-id',
        'docker-ui-sandbox',
        '--mux',
        'tmux',
        '--max-concurrency',
        '2',
        '--name',
        'Docker Remote UI Sandbox',
      ],
    })
    localDaemon = spawnRunnerDaemon({
      apiUrl: SELF_HOSTED.url,
      difflabHome: localHome,
      cwd: ctx.workspaceDir,
      extraEnv: {
        DIFFLAB_API_TOKEN: SELF_HOSTED.token,
        ...(SELF_HOSTED.userId ? { DIFFLAB_USER_ID: SELF_HOSTED.userId } : {}),
      },
      args: [
        'sandbox',
        'up',
        '--env',
        'local',
        '--org',
        SELF_HOSTED.org,
        '--url',
        SELF_HOSTED.url,
        '--mux',
        'tmux',
        '--max-concurrency',
        '1',
        '--name',
        'Alice Docker UI Laptop',
      ],
    })

    await waitForCondition(async () => {
      const ov = await fetchJson<{
        connectedWorkstations: Array<{ status: string }>
        activeSandboxes: Array<{ status: string }>
      }>(
        `${SELF_HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(SELF_HOSTED.org)}`,
        {
          headers: authHeaders(),
        },
      )
      return (
        ov.connectedWorkstations.some((w) => w.status === 'online') &&
        ov.activeSandboxes.some((s) => s.status === 'ready' || s.status === 'online')
      )
    }, 20_000)
  }, 45_000)

  afterAll(async () => {
    await localDaemon?.stop()
    await remoteDaemon?.stop()
    await browserContext?.tracing
      .stop({ path: join(tracesDir, 'mode-docker.zip') })
      .catch(() => undefined)
    await browserContext?.close()
    await browser?.close()
    await ctx?.cleanup()
  })

  it('captures live local running flow, remote fallback flow, offline transition, and Sandbox Config webhooks in Docker self-hosted UI', async () => {
    await page.goto(`${SELF_HOSTED.url}/${encodeURIComponent(SELF_HOSTED.org)}/sandboxes`, {
      waitUntil: 'networkidle',
    })

    const job1 = await fetchJson<{ job: { id: string } }>(
      `${SELF_HOSTED.url}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autoreview',
          command: 'sleep 4 && echo DOCKER_UI_LOCAL_DONE',
        }),
      },
    )
    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${SELF_HOSTED.url}/api/sandboxes/dispatch/${job1.job.id}`,
        { headers: authHeaders() },
      )
      return res.job.status === 'running'
    }, 10_000)

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector(`[data-testid="running-flow-${job1.job.id}"]`, { timeout: 10_000 })
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-running.png'),
      fullPage: true,
    })

    const job2 = await fetchJson<{ job: { id: string } }>(
      `${SELF_HOSTED.url}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autoaddress',
          command: 'sleep 4 && echo DOCKER_UI_REMOTE_DONE',
        }),
      },
    )
    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${SELF_HOSTED.url}/api/sandboxes/dispatch/${job2.job.id}`,
        { headers: authHeaders() },
      )
      return res.job.status === 'running'
    }, 10_000)

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector(`[data-testid="running-flow-${job2.job.id}"]`, { timeout: 10_000 })
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-remote-fallback.png'),
      fullPage: true,
    })

    await localDaemon?.stop()
    localDaemon = null
    await sleep(400)
    await page.getByTestId('refresh-sandboxes-button').click()
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-offline.png'),
      fullPage: true,
    })

    await page.goto(
      `${SELF_HOSTED.url}/${encodeURIComponent(SELF_HOSTED.org)}/sandboxes?tab=config`,
      { waitUntil: 'networkidle' },
    )
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-config.png'),
      fullPage: true,
    })

    await page.goto(`${SELF_HOSTED.url}/${encodeURIComponent(SELF_HOSTED.org)}/webhooks`, {
      waitUntil: 'networkidle',
    })
    await expect(page.getByTestId('webhook-listeners-card').isVisible()).resolves.toBe(true)
    await page.screenshot({
      path: join(screenshotsDir, 'webhooks-listeners.png'),
      fullPage: true,
    })
  }, 60_000)
})

const describeHosted = HOSTED.enabled ? describe : describe.skip

describeHosted('given Mode 3: hosted difflab-io Sandboxes UI (Playwright)', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'mode-hosted')
  const screenshotsDir = join(modeDir, 'screenshots')
  const tracesDir = join(modeDir, 'traces')
  const hostedRunnerName = 'Hosted UI E2E Runner'
  const hostedTmuxSession = `difflab-web-hosted-${Date.now().toString(36).slice(-5)}`

  let ctx: E2ETestContext
  let browser: Browser
  let browserContext: BrowserContext
  let page: Page
  let localDaemon: SpawnedDaemon | null = null
  let hostedRunnerId = ''
  const serverErrors: Array<{ status: number; url: string }> = []
  const pageErrors: string[] = []

  const hostedHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${HOSTED.token}`,
    ...(HOSTED.bypassHeader && HOSTED.bypassValue
      ? { [HOSTED.bypassHeader]: HOSTED.bypassValue }
      : {}),
    ...extra,
  })

  beforeAll(async () => {
    await mkdir(screenshotsDir, { recursive: true })
    await mkdir(tracesDir, { recursive: true })
    ctx = await createE2EContext('web', 'runner', 'mode-hosted')

    browser = await chromium.launch()
    browserContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      extraHTTPHeaders: hostedHeaders(HOSTED.cookie ? { cookie: HOSTED.cookie } : {}),
    })
    await browserContext.tracing.start({ screenshots: true, snapshots: true })
    page = await browserContext.newPage()
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push({ status: res.status(), url: res.url() })
      }
    })
    page.on('pageerror', (err) => {
      pageErrors.push(err.message)
    })

    const localHome = join(ctx.rootDir, 'hosted-ui-home')
    await mkdir(localHome, { recursive: true })
    localDaemon = spawnRunnerDaemon({
      apiUrl: HOSTED.url,
      difflabHome: localHome,
      cwd: ctx.workspaceDir,
      extraEnv: {
        DIFFLAB_API_TOKEN: HOSTED.token,
        ...(HOSTED.bypassHeader && HOSTED.bypassValue
          ? {
              DIFFLAB_E2E_BYPASS_HEADER: HOSTED.bypassHeader,
              DIFFLAB_E2E_BYPASS_VALUE: HOSTED.bypassValue,
            }
          : {}),
      },
      args: [
        'sandbox',
        'up',
        '--env',
        'local',
        '--org',
        HOSTED.org,
        '--url',
        HOSTED.url,
        ...(HOSTED.wsUrl ? ['--ws-url', HOSTED.wsUrl] : []),
        '--mux',
        'tmux',
        '--session',
        hostedTmuxSession,
        '--max-concurrency',
        '1',
        '--name',
        hostedRunnerName,
      ],
    })

    await waitForCondition(async () => {
      const ov = await fetchJson<{
        connectedWorkstations: Array<{
          id: string
          runnerId: string | null
          displayName: string
          status: string
        }>
      }>(`${HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(HOSTED.org)}`, {
        headers: hostedHeaders(),
      })
      const match = ov.connectedWorkstations.find(
        (w) => w.displayName === hostedRunnerName && w.status === 'online',
      )
      if (match) {
        hostedRunnerId = match.runnerId ?? match.id
        return true
      }
      return false
    }, 25_000)
  }, 45_000)

  afterAll(async () => {
    await localDaemon?.stop()
    if (hostedTmuxSession) {
      try {
        execFileSync('tmux', ['kill-session', '-t', hostedTmuxSession], { stdio: 'ignore' })
      } catch {
        // Tmux or session may not exist.
      }
    }
    if (hostedRunnerId) {
      await sleep(300)
      await fetch(`${HOSTED.url}/api/sandboxes/runners/${encodeURIComponent(hostedRunnerId)}`, {
        method: 'DELETE',
        headers: hostedHeaders(),
      }).catch(() => undefined)
    }
    await browserContext?.tracing
      .stop({ path: join(tracesDir, 'mode-hosted.zip') })
      .catch(() => undefined)
    await browserContext?.close()
    await browser?.close()
    await ctx?.cleanup()
  })

  it('verifies local runner online, running flow, and completed transitions on hosted Active tab', async () => {
    await page.goto(`${HOSTED.url}/${encodeURIComponent(HOSTED.org)}/sandboxes`, {
      waitUntil: 'networkidle',
    })
    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector(`text=${hostedRunnerName}`, { timeout: 15_000 })
    const onlineText = await page.getByTestId('connected-workstations-card').innerText()
    expect(onlineText).toContain(hostedRunnerName)
    expect(onlineText.toLowerCase()).toContain('online')
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-online.png'),
      fullPage: true,
    })

    // Dispatch a local flow holding its slot long enough to observe in the UI
    const dispatched = await fetchJson<{ job: { id: string } }>(
      `${HOSTED.url}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: hostedHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: HOSTED.org,
          workspaceKey: HOSTED.workspace,
          flowName: 'autoreview',
          executionTarget: 'local',
          command: 'sleep 6 && echo HOSTED_UI_LOCAL_OK',
        }),
      },
    )

    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${HOSTED.url}/api/sandboxes/dispatch/${encodeURIComponent(dispatched.job.id)}`,
        { headers: hostedHeaders() },
      )
      return res.job.status === 'running' || res.job.status === 'claimed'
    }, 15_000)

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector(`[data-testid="running-flow-${dispatched.job.id}"]`, {
      timeout: 15_000,
    })
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-running.png'),
      fullPage: true,
    })

    // Wait for completion and verify UI clears the running flow on Refresh
    const done = await waitForJobTerminal(HOSTED.url, dispatched.job.id, hostedHeaders(), 45_000)
    expect(done.status).toBe('completed')

    await page.getByTestId('refresh-sandboxes-button').click()
    await page.waitForSelector(`[data-testid="running-flow-${dispatched.job.id}"]`, {
      state: 'detached',
      timeout: 15_000,
    })
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-active-local-completed.png'),
      fullPage: true,
    })

    expect(serverErrors).toHaveLength(0)
    expect(pageErrors).toHaveLength(0)
  }, 90_000)

  const itGceLive = HOSTED.gceLive ? it : it.skip

  itGceLive(
    'dispatches a remote GCE flow, verifies Remote Sandboxes card via Refresh, and waits for completion',
    async () => {
      await page.goto(`${HOSTED.url}/${encodeURIComponent(HOSTED.org)}/sandboxes`, {
        waitUntil: 'networkidle',
      })

      const dispatched = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: hostedHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: HOSTED.org,
          workspaceKey: HOSTED.workspace,
          flowName: 'autoreview',
          executionTarget: 'remote',
          command: 'echo HOSTED_UI_REMOTE_OK',
        }),
      })
      expect(dispatched.routing.target).toBe('remote')

      await waitForCondition(async () => {
        await page.getByTestId('refresh-sandboxes-button').click()
        await sleep(1_000)
        const count = await page
          .locator('[data-testid="active-sandboxes-card"] [data-testid^="sandbox-row-"]')
          .count()
        return count > 0
      }, 60_000)

      await page.screenshot({
        path: join(screenshotsDir, 'sandboxes-active-remote.png'),
        fullPage: true,
      })

      const done = await waitForJobTerminal(HOSTED.url, dispatched.job.id, hostedHeaders(), 360_000)
      expect(done.status).toBe('completed')
      expect(serverErrors).toHaveLength(0)
      expect(pageErrors).toHaveLength(0)
    },
    420_000,
  )

  it('renders Sandbox Config and Webhooks on hosted difflab-io with zero 5xx responses and zero page errors', async () => {
    await page.goto(`${HOSTED.url}/${encodeURIComponent(HOSTED.org)}/sandboxes?tab=config`, {
      waitUntil: 'networkidle',
    })
    await expect(page.getByTestId('workstation-config-card').isVisible()).resolves.toBe(true)
    await page.screenshot({
      path: join(screenshotsDir, 'sandboxes-config.png'),
      fullPage: true,
    })

    await page.goto(`${HOSTED.url}/${encodeURIComponent(HOSTED.org)}/webhooks`, {
      waitUntil: 'networkidle',
    })
    await expect(page.getByTestId('webhook-listeners-card').isVisible()).resolves.toBe(true)
    await page.screenshot({
      path: join(screenshotsDir, 'webhooks-listeners.png'),
      fullPage: true,
    })

    expect(serverErrors).toHaveLength(0)
    expect(pageErrors).toHaveLength(0)
  }, 45_000)
})

// Helpers ---------------------------------------------------------------------
type SpawnedDaemon = {
  readonly child: ChildProcess
  readonly stop: () => Promise<void>
  readonly killHard: () => void
}

function spawnRunnerDaemon(options: {
  readonly apiUrl: string
  readonly difflabHome: string
  readonly cwd: string
  readonly args: string[]
  readonly extraEnv?: Record<string, string>
}): SpawnedDaemon {
  const env = buildCleanEnv({
    DIFFLAB_HOME: options.difflabHome,
    DIFFLAB_API_URL: options.apiUrl,
    DIFFLAB_LOG: 'debug',
    ...options.extraEnv,
  })
  const child = spawn(process.execPath, [CLI_ENTRYPOINT, ...options.args], {
    cwd: options.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return {
    child,
    killHard() {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already terminated.
      }
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.kill('SIGTERM')
      const deadline = Date.now() + 4_000
      while (Date.now() < deadline) {
        if (child.exitCode !== null || child.signalCode !== null) break
        await sleep(50)
      }
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL')
        } catch {
          // Already terminated.
        }
      }
    },
  }
}

async function fetchJson<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    const body = await res.text()
    throw new Error(`HTTP ${res.status} for ${url}: ${body}`)
  }
  return (await res.json()) as T
}

async function waitForJobTerminal(
  baseUrl: string,
  jobId: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ id: string; status: string }> {
  const deadline = Date.now() + timeoutMs
  let lastStatus = 'unknown'
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/sandboxes/dispatch/${encodeURIComponent(jobId)}`, {
      headers,
    })
    if (res.ok) {
      const payload = (await res.json()) as { job: { id: string; status: string } }
      lastStatus = payload.job.status
      if (lastStatus === 'completed' || lastStatus === 'failed' || lastStatus === 'cancelled') {
        return payload.job
      }
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for job ${jobId} to finish (last status=${lastStatus})`)
}

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate().catch(() => false)) return
    await sleep(150)
  }
  throw new Error(`Condition did not converge within ${timeoutMs}ms`)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

async function writeRunnerConfigYaml(
  homeDir: string,
  config: {
    readonly mux: 'herdr' | 'tmux'
    readonly session: string
    readonly projectsDir: string
    readonly worktreesDir: string
    readonly repos: Record<string, string>
  },
): Promise<void> {
  await mkdir(homeDir, { recursive: true })
  const repoLines = Object.entries(config.repos)
    .map(([key, value]) => `    ${key}: ${JSON.stringify(value)}`)
    .join('\n')
  const content = [
    'runner:',
    `  mux: ${config.mux}`,
    `  session: ${config.session}`,
    `  projectsDir: ${JSON.stringify(config.projectsDir)}`,
    `  worktreesDir: ${JSON.stringify(config.worktreesDir)}`,
    '  repos:',
    repoLines,
    '',
  ].join('\n')
  await writeFile(join(homeDir, 'config.yaml'), content, 'utf8')
}
