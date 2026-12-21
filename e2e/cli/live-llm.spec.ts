import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { chromium } from 'playwright'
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
const LIVE_LLM_ENABLED = process.env.DIFFLAB_E2E_LIVE_LLM === '1'
const LIVE_LLM_OUTPUTS = join(OUTPUTS_ROOT, 'runner', 'live-llm')
const TEST_REPO_URL = 'https://github.com/difflab-io/difflab-e2e'
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY?.trim() ?? ''
const HAS_HERDR = hasBinaryOnPath('herdr')
const HAS_PI = hasBinaryOnPath('pi')

const SELF_HOSTED = {
  url: process.env.E2E_SELF_HOSTED_URL?.trim().replace(/\/+$/, '') ?? '',
  token: process.env.E2E_SELF_HOSTED_TOKEN?.trim() ?? '',
  org: process.env.E2E_SELF_HOSTED_ORG?.trim() ?? '',
  orgId: process.env.E2E_SELF_HOSTED_ORG_ID?.trim() ?? '',
  workspace: process.env.E2E_SELF_HOSTED_WORKSPACE?.trim() ?? 'E2E',
  userId: process.env.E2E_SELF_HOSTED_USER_ID?.trim() ?? '',
  enabled: Boolean(
    LIVE_LLM_ENABLED &&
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
  bypassHeader: process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() ?? '',
  bypassValue: process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim() ?? '',
  gceLive: process.env.DIFFLAB_E2E_GCE_LIVE === '1',
  enabled: Boolean(
    LIVE_LLM_ENABLED &&
    process.env.DIFFLAB_E2E_BASE_URL?.trim() &&
    process.env.DIFFLAB_E2E_TOKEN?.trim() &&
    process.env.DIFFLAB_E2E_ORG?.trim() &&
    process.env.DIFFLAB_E2E_SANDBOX_ENABLED === '1',
  ),
}

const describeLocalLive =
  LIVE_LLM_ENABLED && HAS_PI && Boolean(OPENROUTER_API_KEY) ? describe : describe.skip
const describeDockerLive = SELF_HOSTED.enabled ? describe : describe.skip
const describeHostedLive = HOSTED.enabled ? describe : describe.skip

// Tests -----------------------------------------------------------------------
describeLocalLive(
  'given Live LLM Mode 2: local-only Difflab server + real pi coding harness',
  () => {
    const modeDir = join(LIVE_LLM_OUTPUTS, 'mode-local')
    const apiOutDir = join(modeDir, 'api')
    const logsOutDir = join(modeDir, 'logs')
    const shotsOutDir = join(modeDir, 'screenshots')

    let ctx: E2ETestContext
    let server: RunningApiServer
    let localDaemon: SpawnedDaemon | null = null
    let muxSession = ''
    let muxBackend: 'herdr' | 'tmux' = 'tmux'

    beforeAll(async () => {
      await mkdir(apiOutDir, { recursive: true })
      await mkdir(logsOutDir, { recursive: true })
      await mkdir(shotsOutDir, { recursive: true })

      ctx = await createE2EContext('cli', 'runner', 'live-llm-local')
      const repoDir = await createGitRepository(ctx.workspaceDir, {
        subpath: 'difflab-e2e',
        originUrl: TEST_REPO_URL,
      })
      muxBackend = HAS_HERDR ? 'herdr' : 'tmux'
      muxSession = `difflab-live-local-${Date.now().toString(36).slice(-5)}`
      await writeLivePiConfigYaml(ctx.difflabHome, {
        mux: muxBackend,
        session: muxSession,
        projectsDir: ctx.workspaceDir,
        worktreesDir: join(ctx.rootDir, 'worktrees'),
        repos: { DIFFLAB: repoDir },
      })

      const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
      await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
      await db.workspaces.createWorkspace('DIFFLAB', 'Difflab', [TEST_REPO_URL])
      await db.close()

      server = await ctx.startApiServer({ mode: 'local' })

      const piAgentDir = join(ctx.rootDir, 'pi-agent')
      await mkdir(piAgentDir, { recursive: true })
      localDaemon = spawnLiveRunnerDaemon({
        apiUrl: server.serverUrl,
        difflabHome: ctx.difflabHome,
        cwd: ctx.workspaceDir,
        piAgentDir,
        args: [
          'sandbox',
          'up',
          '--env',
          'local',
          '--url',
          server.serverUrl,
          '--mux',
          muxBackend,
          '--session',
          muxSession,
          '--agent',
          'pi',
          '--post-run',
          'exit',
          '--max-concurrency',
          '1',
          '--name',
          'Live LLM Local Workstation',
        ],
        logFile: join(logsOutDir, 'daemon-local.jsonl'),
      })

      await waitForRunnerOnline(server.serverUrl, 'sid', 'Live LLM Local Workstation', {}, 25_000)
    }, 60_000)

    afterAll(async () => {
      await localDaemon?.stop()
      cleanupMuxSession(muxBackend, muxSession)
      await server?.stop()
      await ctx?.cleanup()
    })

    it('when dispatching a prompt-only flow to the local workstation, then pi executes a live LLM turn, persists real token usage, and renders in Sandboxes UI', async () => {
      const dispatched = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${server.serverUrl}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgSlug: 'sid',
          workspaceKey: 'DIFFLAB',
          flowName: 'autospec',
          executionTarget: 'local',
          prompt:
            'Do not run any tools, do not read or edit any files, and do not follow slash commands. Reply with exactly LIVE_LLM_LOCAL_OK and nothing else.',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-local.json'), dispatched)
      expect(dispatched.routing.target).toBe('local')

      const done = await waitForJobTerminal(server.serverUrl, dispatched.job.id, {}, 120_000)
      await writeJsonArtifact(join(apiOutDir, 'job-local.json'), done)

      const overview = await fetchJson(`${server.serverUrl}/api/sandboxes/overview?orgSlug=sid`)
      await writeJsonArtifact(join(apiOutDir, 'overview-local.json'), overview)

      const metrics = await fetchFlowRunMetrics(server.serverUrl, 'sid', 'DIFFLAB', {})
      await writeJsonArtifact(join(apiOutDir, 'metrics-local.json'), metrics)

      const jobDir = join(ctx.difflabHome, 'runners', 'jobs', dispatched.job.id)
      await copyJobArtifacts(jobDir, join(logsOutDir, 'job-local'))

      const outputLog = await readFile(join(jobDir, 'output.log'), 'utf8')
      const exitJson = JSON.parse(await readFile(join(jobDir, 'exit.json'), 'utf8')) as {
        exitCode: number
        tokensInput?: number
        tokensOutput?: number
        modelUsage?: Array<{ model: string; tokensInput: number; tokensOutput: number }>
      }

      const run = metrics.recentRuns.find((r) => r.id === done.flowRunId)
      const runModels = metrics.modelUsage.filter((m) => m.flowRunId === done.flowRunId)

      expect(done.status).toBe('completed')
      expect(exitJson.exitCode).toBe(0)
      expect(outputLog).toContain('LIVE_LLM_LOCAL_OK')
      expect((exitJson.tokensInput ?? 0) + (exitJson.tokensOutput ?? 0)).toBeGreaterThan(0)
      expect(exitJson.modelUsage?.length ?? 0).toBeGreaterThan(0)
      expect(run).toBeDefined()
      expect((run?.tokensInput ?? 0) + (run?.tokensOutput ?? 0)).toBeGreaterThan(0)
      expect(runModels.length).toBeGreaterThan(0)

      await captureScreenshot(
        `${server.serverUrl}/sid/sandboxes`,
        join(shotsOutDir, 'sandboxes-local-live-llm.png'),
      )
    }, 180_000)
  },
)

describeDockerLive(
  'given Live LLM Mode 1: Docker self-hosted stack (local workstation + remote container pi LLM)',
  () => {
    const modeDir = join(LIVE_LLM_OUTPUTS, 'mode-docker')
    const apiOutDir = join(modeDir, 'api')
    const logsOutDir = join(modeDir, 'logs')
    const shotsOutDir = join(modeDir, 'screenshots')

    let ctx: E2ETestContext
    let localDaemon: SpawnedDaemon | null = null
    let muxSession = ''
    let localRunnerId = ''

    const authHeaders = (extra?: Record<string, string>): Record<string, string> => ({
      authorization: `Bearer ${SELF_HOSTED.token}`,
      ...(SELF_HOSTED.userId ? { 'x-difflab-user': SELF_HOSTED.userId } : {}),
      ...(SELF_HOSTED.orgId ? { 'x-difflab-org': SELF_HOSTED.orgId } : {}),
      ...extra,
    })

    beforeAll(async () => {
      await mkdir(apiOutDir, { recursive: true })
      await mkdir(logsOutDir, { recursive: true })
      await mkdir(shotsOutDir, { recursive: true })

      ctx = await createE2EContext('cli', 'runner', 'live-llm-docker')
      const repoDir = await createGitRepository(ctx.workspaceDir, {
        subpath: 'difflab-e2e',
        originUrl: TEST_REPO_URL,
      })
      muxSession = `difflab-live-docker-${Date.now().toString(36).slice(-5)}`
      await writeLivePiConfigYaml(ctx.difflabHome, {
        mux: 'tmux',
        session: muxSession,
        projectsDir: ctx.workspaceDir,
        worktreesDir: join(ctx.rootDir, 'worktrees'),
        repos: { [SELF_HOSTED.workspace]: repoDir },
      })

      const piAgentDir = join(ctx.rootDir, 'pi-agent')
      await mkdir(piAgentDir, { recursive: true })
      localDaemon = spawnLiveRunnerDaemon({
        apiUrl: SELF_HOSTED.url,
        difflabHome: ctx.difflabHome,
        cwd: ctx.workspaceDir,
        piAgentDir,
        extraEnv: {
          DIFFLAB_API_TOKEN: SELF_HOSTED.token,
          DIFFLAB_ORG: SELF_HOSTED.orgId || SELF_HOSTED.org,
          ...(SELF_HOSTED.userId ? { DIFFLAB_USER_ID: SELF_HOSTED.userId } : {}),
        },
        args: [
          'sandbox',
          'up',
          '--env',
          'local',
          '--url',
          SELF_HOSTED.url,
          '--org',
          SELF_HOSTED.org,
          '--mux',
          'tmux',
          '--session',
          muxSession,
          '--agent',
          'pi',
          '--post-run',
          'exit',
          '--max-concurrency',
          '1',
          '--name',
          'Live LLM Docker Local Runner',
        ],
        logFile: join(logsOutDir, 'daemon-local.jsonl'),
      })

      localRunnerId = await waitForRunnerOnline(
        SELF_HOSTED.url,
        SELF_HOSTED.org,
        'Live LLM Docker Local Runner',
        authHeaders(),
        25_000,
      )
    }, 60_000)

    afterAll(async () => {
      await localDaemon?.stop()
      cleanupMuxSession('tmux', muxSession)
      if (localRunnerId) {
        await fetch(
          `${SELF_HOSTED.url}/api/sandboxes/runners/${encodeURIComponent(localRunnerId)}`,
          { method: 'DELETE', headers: authHeaders() },
        ).catch(() => undefined)
      }
      await ctx?.cleanup()
    })

    it('when dispatching live LLM prompts locally and remotely against Docker Compose, then both complete with real token usage and Sandboxes UI snapshots', async () => {
      const localDispatch = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${SELF_HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autospec',
          executionTarget: 'local',
          prompt:
            'Do not run any tools, do not read or edit any files, and do not follow slash commands. Reply with exactly LIVE_LLM_DOCKER_LOCAL_OK and nothing else.',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-local.json'), localDispatch)
      expect(localDispatch.routing.target).toBe('local')

      const localDone = await waitForJobTerminal(
        SELF_HOSTED.url,
        localDispatch.job.id,
        authHeaders(),
        120_000,
      )
      await writeJsonArtifact(join(apiOutDir, 'job-local.json'), localDone)
      await copyJobArtifacts(
        join(ctx.difflabHome, 'runners', 'jobs', localDispatch.job.id),
        join(logsOutDir, 'job-local'),
      )
      expect(localDone.status).toBe('completed')

      const remoteDispatch = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${SELF_HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autoreview',
          executionTarget: 'remote',
          prompt:
            'Do not run any tools, do not read or edit any files, and do not follow slash commands. Reply with exactly LIVE_LLM_DOCKER_REMOTE_OK and nothing else.',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-remote.json'), remoteDispatch)
      expect(remoteDispatch.routing.target).toBe('remote')

      const remoteDone = await waitForJobTerminal(
        SELF_HOSTED.url,
        remoteDispatch.job.id,
        authHeaders(),
        180_000,
      )
      await writeJsonArtifact(join(apiOutDir, 'job-remote.json'), remoteDone)
      expect(remoteDone.status).toBe('completed')

      const metrics = await fetchFlowRunMetrics(
        SELF_HOSTED.url,
        SELF_HOSTED.org,
        SELF_HOSTED.workspace,
        authHeaders(),
      )
      await writeJsonArtifact(join(apiOutDir, 'metrics-docker.json'), metrics)

      const localRun = metrics.recentRuns.find((r) => r.id === localDone.flowRunId)
      const remoteRun = metrics.recentRuns.find((r) => r.id === remoteDone.flowRunId)
      expect((localRun?.tokensInput ?? 0) + (localRun?.tokensOutput ?? 0)).toBeGreaterThan(0)
      expect((remoteRun?.tokensInput ?? 0) + (remoteRun?.tokensOutput ?? 0)).toBeGreaterThan(0)

      const overview = await fetchJson(
        `${SELF_HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(SELF_HOSTED.org)}`,
        { headers: authHeaders() },
      )
      await writeJsonArtifact(join(apiOutDir, 'overview-docker.json'), overview)

      await captureScreenshot(
        `${SELF_HOSTED.url}/${encodeURIComponent(SELF_HOSTED.org)}/sandboxes`,
        join(shotsOutDir, 'sandboxes-docker-live-llm.png'),
        authHeaders(),
      )
    }, 360_000)
  },
)

describeHostedLive(
  'given Live LLM Mode 3: hosted difflab-io preview (Cloud Run WSS local + live GCE remote pi LLM)',
  () => {
    const modeDir = join(LIVE_LLM_OUTPUTS, 'mode-hosted')
    const apiOutDir = join(modeDir, 'api')
    const logsOutDir = join(modeDir, 'logs')
    const shotsOutDir = join(modeDir, 'screenshots')

    let ctx: E2ETestContext
    let localDaemon: SpawnedDaemon | null = null
    let muxSession = ''
    let localRunnerId = ''
    let muxBackend: 'herdr' | 'tmux' = 'tmux'

    const hostedHeaders = (extra?: Record<string, string>): Record<string, string> => ({
      authorization: `Bearer ${HOSTED.token}`,
      ...(HOSTED.bypassHeader && HOSTED.bypassValue
        ? { [HOSTED.bypassHeader]: HOSTED.bypassValue }
        : {}),
      ...extra,
    })

    beforeAll(async () => {
      await mkdir(apiOutDir, { recursive: true })
      await mkdir(logsOutDir, { recursive: true })
      await mkdir(shotsOutDir, { recursive: true })

      ctx = await createE2EContext('cli', 'runner', 'live-llm-hosted')
      muxBackend = HAS_HERDR ? 'herdr' : 'tmux'
      muxSession = `difflab-live-hosted-${Date.now().toString(36).slice(-5)}`
      await writeLivePiConfigYaml(ctx.difflabHome, {
        mux: muxBackend,
        session: muxSession,
        projectsDir: ctx.workspaceDir,
        worktreesDir: join(ctx.rootDir, 'worktrees'),
      })

      const piAgentDir = join(ctx.rootDir, 'pi-agent')
      await mkdir(piAgentDir, { recursive: true })
      localDaemon = spawnLiveRunnerDaemon({
        apiUrl: HOSTED.url,
        difflabHome: ctx.difflabHome,
        cwd: ctx.workspaceDir,
        piAgentDir,
        extraEnv: {
          DIFFLAB_API_TOKEN: HOSTED.token,
          DIFFLAB_ORG: HOSTED.org,
          ...(HOSTED.wsUrl ? { DIFFLAB_RUNNER_WS_URL: HOSTED.wsUrl } : {}),
          ...(HOSTED.bypassHeader ? { DIFFLAB_E2E_BYPASS_HEADER: HOSTED.bypassHeader } : {}),
          ...(HOSTED.bypassValue ? { DIFFLAB_E2E_BYPASS_VALUE: HOSTED.bypassValue } : {}),
        },
        args: [
          'sandbox',
          'up',
          '--env',
          'local',
          '--url',
          HOSTED.url,
          ...(HOSTED.wsUrl ? ['--ws-url', HOSTED.wsUrl] : []),
          '--org',
          HOSTED.org,
          '--mux',
          muxBackend,
          '--session',
          muxSession,
          '--agent',
          'pi',
          '--post-run',
          'exit',
          '--max-concurrency',
          '1',
          '--name',
          'Live LLM Hosted Local Runner',
        ],
        logFile: join(logsOutDir, 'daemon-local.jsonl'),
      })

      localRunnerId = await waitForRunnerOnline(
        HOSTED.url,
        HOSTED.org,
        'Live LLM Hosted Local Runner',
        hostedHeaders(),
        30_000,
      )
    }, 60_000)

    afterAll(async () => {
      await localDaemon?.stop()
      cleanupMuxSession(muxBackend, muxSession)
      if (localRunnerId) {
        await fetch(`${HOSTED.url}/api/sandboxes/runners/${encodeURIComponent(localRunnerId)}`, {
          method: 'DELETE',
          headers: hostedHeaders(),
        }).catch(() => undefined)
      }
      await ctx?.cleanup()
    })

    it('when dispatching a live LLM prompt to the hosted local workstation over WSS, then pi completes with real token usage', async () => {
      const dispatched = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: hostedHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: HOSTED.org,
          workspaceKey: HOSTED.workspace,
          flowName: 'autospec',
          executionTarget: 'local',
          prompt:
            'Do not run any tools, do not read or edit any files, and do not follow slash commands. Reply with exactly LIVE_LLM_HOSTED_LOCAL_OK and nothing else.',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-local.json'), dispatched)
      expect(dispatched.routing.target).toBe('local')

      const done = await waitForJobTerminal(HOSTED.url, dispatched.job.id, hostedHeaders(), 120_000)
      await writeJsonArtifact(join(apiOutDir, 'job-local.json'), done)
      await copyJobArtifacts(
        join(ctx.difflabHome, 'runners', 'jobs', dispatched.job.id),
        join(logsOutDir, 'job-local'),
      )

      const outputLog = await readFile(
        join(ctx.difflabHome, 'runners', 'jobs', dispatched.job.id, 'output.log'),
        'utf8',
      )
      const metrics = await fetchFlowRunMetrics(
        HOSTED.url,
        HOSTED.org,
        HOSTED.workspace,
        hostedHeaders(),
      )
      await writeJsonArtifact(join(apiOutDir, 'metrics-hosted-local.json'), metrics)
      const run = metrics.recentRuns.find((r) => r.id === done.flowRunId)
      expect(done.status).toBe('completed')
      expect(outputLog).toContain('LIVE_LLM_HOSTED_LOCAL_OK')
      expect((run?.tokensInput ?? 0) + (run?.tokensOutput ?? 0)).toBeGreaterThan(0)
    }, 180_000)

    const itGceLive = HOSTED.gceLive ? it : it.skip

    itGceLive(
      'when dispatching a live LLM prompt to a remote GCE sandbox on hosted preview, then the GCE VM executes pi and persists real token usage',
      async () => {
        const dispatched = await fetchJson<{
          job: { id: string }
          routing: { target: string; reason: string; sandboxId?: string }
        }>(`${HOSTED.url}/api/sandboxes/dispatch`, {
          method: 'POST',
          headers: hostedHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({
            orgSlug: HOSTED.org,
            workspaceKey: HOSTED.workspace,
            flowName: 'autoreview',
            executionTarget: 'remote',
            harnessKind: 'pi',
            prompt:
              'Do not run any tools, do not read or edit any files, and do not follow slash commands. Reply with exactly LIVE_LLM_HOSTED_REMOTE_OK and nothing else.',
          }),
        })
        await writeJsonArtifact(join(apiOutDir, 'dispatch-remote.json'), dispatched)
        expect(dispatched.routing.target).toBe('remote')

        const done = await waitForJobTerminal(
          HOSTED.url,
          dispatched.job.id,
          hostedHeaders(),
          420_000,
        )
        await writeJsonArtifact(join(apiOutDir, 'job-remote.json'), done)

        const overview = await fetchJson(
          `${HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(HOSTED.org)}`,
          { headers: hostedHeaders() },
        )
        await writeJsonArtifact(join(apiOutDir, 'overview-hosted.json'), overview)

        const metrics = await fetchFlowRunMetrics(
          HOSTED.url,
          HOSTED.org,
          HOSTED.workspace,
          hostedHeaders(),
        )
        await writeJsonArtifact(join(apiOutDir, 'metrics-hosted-remote.json'), metrics)
        const run = metrics.recentRuns.find((r) => r.id === done.flowRunId)

        expect(done.status).toBe('completed')
        expect((run?.tokensInput ?? 0) + (run?.tokensOutput ?? 0)).toBeGreaterThan(0)

        await captureScreenshot(
          `${HOSTED.url}/${encodeURIComponent(HOSTED.org)}/sandboxes`,
          join(shotsOutDir, 'sandboxes-hosted-live-llm.png'),
          hostedHeaders(),
        )
      },
      480_000,
    )
  },
)

// Helpers ---------------------------------------------------------------------
type SpawnedDaemon = {
  readonly child: ChildProcess
  readonly stop: () => Promise<void>
}

type JobSnapshot = {
  readonly id: string
  readonly flowRunId?: string | null
  readonly status: string
  readonly errorMessage?: string | null
  readonly conversationId?: string | null
  readonly harnessKind?: string | null
}

type MetricsSnapshot = {
  readonly recentRuns: Array<{
    readonly id: string
    readonly tokensInput: number
    readonly tokensOutput: number
    readonly costUsdMicros: number
  }>
  readonly modelUsage: Array<{
    readonly flowRunId: string
    readonly harness: string
    readonly model: string
    readonly tokensInput: number
    readonly tokensOutput: number
    readonly costUsdMicros: number
  }>
}

function hasBinaryOnPath(bin: string): boolean {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function spawnLiveRunnerDaemon(options: {
  readonly apiUrl: string
  readonly difflabHome: string
  readonly cwd: string
  readonly piAgentDir: string
  readonly args: string[]
  readonly logFile: string
  readonly extraEnv?: Record<string, string>
}): SpawnedDaemon {
  const env = buildCleanEnv({
    DIFFLAB_HOME: options.difflabHome,
    DIFFLAB_API_URL: options.apiUrl,
    DIFFLAB_LOG: 'debug',
    OPENROUTER_API_KEY,
    PI_CODING_AGENT_DIR: options.piAgentDir,
    ...options.extraEnv,
  })
  // Ensure clean OpenRouter routing without stale personal provider keys
  delete env.DEEPSEEK_API_KEY
  delete env.OPENAI_API_KEY
  delete env.ANTHROPIC_API_KEY

  const child = spawn(process.execPath, [CLI_ENTRYPOINT, ...options.args], {
    cwd: options.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const chunks: string[] = []
  const flush = () => writeFile(options.logFile, chunks.join(''), 'utf8').catch(() => undefined)
  child.stdout?.on('data', (buf: Buffer) => {
    chunks.push(buf.toString('utf8'))
    void flush()
  })
  child.stderr?.on('data', (buf: Buffer) => {
    chunks.push(buf.toString('utf8'))
    void flush()
  })
  return {
    child,
    async stop() {
      if (child.exitCode !== null || child.killed) {
        await flush()
        return
      }
      child.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          resolve()
        }, 5_000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      await flush()
    },
  }
}

async function writeLivePiConfigYaml(
  difflabHome: string,
  options: {
    readonly mux: 'herdr' | 'tmux'
    readonly session: string
    readonly projectsDir: string
    readonly worktreesDir: string
    readonly repos?: Record<string, string>
  },
): Promise<void> {
  await mkdir(difflabHome, { recursive: true })
  const repoLines = Object.entries(options.repos ?? {})
    .map(([k, v]) => `    ${k}: ${JSON.stringify(v)}`)
    .join('\n')
  const yaml = [
    'schemaVersion: 1',
    'runner:',
    `  mux: ${options.mux}`,
    `  session: ${options.session}`,
    `  projectsDir: ${JSON.stringify(options.projectsDir)}`,
    `  worktreesDir: ${JSON.stringify(options.worktreesDir)}`,
    '  agent: pi',
    '  maxConcurrency: 1',
    '  repos:' + (repoLines ? `\n${repoLines}` : ' {}'),
    'harnesses:',
    '  default: pi',
    '  pi:',
    '    outputFormat: json',
    '    postRun: exit',
    '    extraArgs:',
    '      - "--no-extensions"',
    '',
  ].join('\n')
  await writeFile(join(difflabHome, 'config.yaml'), yaml, 'utf8')
}

function cleanupMuxSession(backend: 'herdr' | 'tmux', session: string): void {
  if (!session) return
  try {
    if (backend === 'herdr') {
      execFileSync('herdr', ['--session', session, 'server', 'stop'], { stdio: 'ignore' })
    } else {
      execFileSync('tmux', ['kill-session', '-t', session], { stdio: 'ignore' })
    }
  } catch {
    // Session may already be stopped
  }
}

async function copyJobArtifacts(sourceDir: string, targetDir: string): Promise<void> {
  await mkdir(targetDir, { recursive: true })
  for (const name of ['output.log', 'events.jsonl', 'exit.json', 'meta.json']) {
    const src = join(sourceDir, name)
    if (existsSync(src)) {
      await cp(src, join(targetDir, name))
    }
  }
}

async function captureScreenshot(
  url: string,
  outputPath: string,
  extraHTTPHeaders?: Record<string, string>,
): Promise<void> {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
    })
    const page = await context.newPage()
    await page.goto(url, { waitUntil: 'networkidle' })
    await page.screenshot({ path: outputPath, fullPage: true })
    await context.close()
  } finally {
    await browser.close()
  }
}

async function fetchJson<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 400)}`)
  }
  return JSON.parse(text) as T
}

async function waitForRunnerOnline(
  baseUrl: string,
  orgSlug: string,
  displayName: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const ov = await fetchJson<{
        connectedWorkstations: Array<{ id: string; displayName: string; status: string }>
      }>(`${baseUrl}/api/sandboxes/overview?orgSlug=${encodeURIComponent(orgSlug)}`, { headers })
      const match = ov.connectedWorkstations.find(
        (r) => r.displayName === displayName && r.status === 'online',
      )
      if (match) return match.id
    } catch {
      // retry until timeout
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  throw new Error(`Timed out waiting for runner ${displayName} to register online`)
}

async function waitForJobTerminal(
  baseUrl: string,
  jobId: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<JobSnapshot> {
  const deadline = Date.now() + timeoutMs
  let lastStatus = 'unknown'
  while (Date.now() < deadline) {
    const res = await fetchJson<{ job: JobSnapshot }>(
      `${baseUrl}/api/sandboxes/dispatch/${encodeURIComponent(jobId)}`,
      { headers },
    )
    lastStatus = res.job.status
    if (
      res.job.status === 'completed' ||
      res.job.status === 'failed' ||
      res.job.status === 'interrupted'
    ) {
      return res.job
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  throw new Error(`Timed out waiting for job ${jobId} (last status=${lastStatus})`)
}

async function fetchFlowRunMetrics(
  baseUrl: string,
  owner: string,
  workspaceKey: string,
  headers: Record<string, string>,
): Promise<MetricsSnapshot> {
  return await fetchJson<MetricsSnapshot>(
    `${baseUrl}/api/metrics?owner=${encodeURIComponent(owner)}&workspaceKey=${encodeURIComponent(workspaceKey)}`,
    { headers },
  )
}

async function writeJsonArtifact(path: string, data: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}
