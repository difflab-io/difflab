import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createGitRepository } from '../common/fixtures.js'
import {
  buildCleanEnv,
  CLI_ENTRYPOINT,
  createE2EContext,
  OUTPUTS_ROOT,
  REPO_ROOT,
  type E2ETestContext,
  type RunningApiServer,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const RUNNER_OUTPUTS = join(OUTPUTS_ROOT, 'runner')
const DEV_ENCRYPTION_KEY = 'difflab-e2e-encryption-key-32-bytes-ok!'
const TEST_REPO_URL = 'https://github.com/difflab-io/difflab-e2e'
const TEST_REPO_SLUG = 'github.com--difflab-io--difflab-e2e'
const HAS_HERDR = hasBinaryOnPath('herdr')

const SELF_HOSTED = {
  url: process.env.E2E_SELF_HOSTED_URL?.trim().replace(/\/+$/, '') ?? '',
  token: process.env.E2E_SELF_HOSTED_TOKEN?.trim() ?? '',
  org: process.env.E2E_SELF_HOSTED_ORG?.trim() ?? '',
  workspace: process.env.E2E_SELF_HOSTED_WORKSPACE?.trim() ?? 'DIFFLAB',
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
describe('given Mode 2: local-only Difflab server (SQLite + WebSocket runner hub)', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'mode-local')
  const apiOutDir = join(modeDir, 'api')
  const logsOutDir = join(modeDir, 'logs')

  let ctx: E2ETestContext
  let server: RunningApiServer
  let localDaemon: SpawnedDaemon | null = null
  let daemonHome = ''
  let repoDir = ''
  let localTmuxSession = ''
  let githubIntegrationId = ''
  let githubSecret = ''
  let linearIntegrationId = ''
  let linearSecret = ''

  beforeAll(async () => {
    await mkdir(apiOutDir, { recursive: true })
    await mkdir(logsOutDir, { recursive: true })

    ctx = await createE2EContext('cli', 'runner', 'mode-local')
    daemonHome = ctx.difflabHome
    repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'difflab-e2e',
      originUrl: TEST_REPO_URL,
    })
    localTmuxSession = `difflab-e2e-local-${Date.now().toString(36).slice(-5)}`
    await writeRunnerConfigYaml(daemonHome, {
      mux: 'tmux',
      session: localTmuxSession,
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
        SESSION_SECRET: 'local-runner-e2e-session-secret-32chars',
      },
    })

    // Start local runner daemon with maxConcurrency=1
    localDaemon = spawnRunnerDaemon({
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
        'Local Dev Workstation',
      ],
      logFile: join(logsOutDir, 'daemon-local.jsonl'),
    })

    await waitForCondition(async () => {
      const overview = await fetchJson<{ connectedWorkstations: Array<{ status: string }> }>(
        `${server.serverUrl}/api/sandboxes/overview`,
      )
      return overview.connectedWorkstations.some((w) => w.status === 'online')
    }, 15_000)

    const initialOverview = await fetchJson(`${server.serverUrl}/api/sandboxes/overview`)
    await writeJsonArtifact(join(apiOutDir, 'overview-local.json'), initialOverview)
  }, 45_000)

  afterAll(async () => {
    await localDaemon?.stop()
    killTmuxSession(localTmuxSession)
    await ctx?.cleanup()
  })

  it('when dispatching two flows with maxConcurrency=1, then job 1 runs immediately via WebSocket and job 2 queues and completes sequentially', async () => {
    // Arrange
    const marker1 = join(ctx.workspaceDir, 'job1.txt')
    const marker2 = join(ctx.workspaceDir, 'job2.txt')

    // Act
    const dispatch1 = await fetchJson<{
      job: { id: string; status: string }
      routing: { target: string; reason: string }
    }>(`${server.serverUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceKey: 'DIFFLAB',
        flowName: 'autoreview',
        command: `test -L .difflab && sleep 0.6 && echo "JOB1_OK" > "${marker1}" && echo "JOB1_OUTPUT"`,
      }),
    })
    await writeJsonArtifact(join(apiOutDir, 'dispatch-local.json'), dispatch1)

    const dispatch2 = await fetchJson<{
      job: { id: string; status: string }
      routing: { target: string; reason: string }
    }>(`${server.serverUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceKey: 'DIFFLAB',
        flowName: 'autoaddress',
        command: `echo "JOB2_OK" > "${marker2}" && echo "JOB2_OUTPUT"`,
      }),
    })

    const done1 = await waitForJobTerminal(server.serverUrl, dispatch1.job.id, {}, 20_000)
    const done2 = await waitForJobTerminal(server.serverUrl, dispatch2.job.id, {}, 20_000)

    // Retain verifiable daemon job artifacts
    const job1Dir = join(daemonHome, 'runners', 'jobs', dispatch1.job.id)
    await cp(join(job1Dir, 'meta.json'), join(logsOutDir, 'job-meta.json')).catch(() => undefined)
    await cp(join(job1Dir, 'exit.json'), join(logsOutDir, 'job-exit.json')).catch(() => undefined)
    await cp(join(job1Dir, 'output.log'), join(logsOutDir, 'job-output.log')).catch(() => undefined)
    await cp(join(daemonHome, 'runner-state.json'), join(logsOutDir, 'runner-state.json')).catch(
      () => undefined,
    )

    // Assert
    expect(dispatch1.routing.target).toBe('local')
    expect(dispatch1.routing.reason).toBe('local_online')
    expect(done1.status).toBe('completed')
    expect(done2.status).toBe('completed')
    expect((await readFile(marker1, 'utf8')).trim()).toBe('JOB1_OK')
    expect((await readFile(marker2, 'utf8')).trim()).toBe('JOB2_OK')

    // Verify FLOW.md + logs.jsonl were recorded into the local workspace store and served by the artifacts API
    const flowArtifacts = await fetchJson<{
      artifacts: Array<{
        slug: string
        repoSlug: string
        title: string
        status: string | null
        fileCount: number
      }>
    }>(`${server.serverUrl}/api/workspaces/DIFFLAB/artifacts?kind=flow`)
    await writeJsonArtifact(join(apiOutDir, 'flow-artifacts-local.json'), flowArtifacts)
    const job1ShortId = dispatch1.job.id
      .replaceAll(/[^a-zA-Z0-9]/g, '')
      .slice(0, 8)
      .toLowerCase()
    const job1Artifact = flowArtifacts.artifacts.find(
      (a) => a.repoSlug === TEST_REPO_SLUG && a.slug.includes(`autoreview-${job1ShortId}`),
    )
    expect(job1Artifact).toBeDefined()
    expect(job1Artifact?.status).toBe('completed')
    expect(job1Artifact?.fileCount).toBeGreaterThanOrEqual(2)
    const job1Detail = await fetchJson<{
      artifact: {
        files: Array<{ relativePath: string; content: string }>
      }
    }>(
      `${server.serverUrl}/api/workspaces/DIFFLAB/artifacts/flow/${encodeURIComponent(TEST_REPO_SLUG)}/${encodeURIComponent(job1Artifact?.slug ?? '')}`,
    )
    expect(job1Detail.artifact.files.find((f) => f.relativePath === 'FLOW.md')?.content).toContain(
      '- **Status:** completed',
    )
    expect(
      job1Detail.artifact.files.find((f) => f.relativePath === 'logs.jsonl')?.content,
    ).toContain('JOB1_OUTPUT')

    // Verify proper bot attribution recorded on both flow_dispatch_jobs and flow_runs / metrics
    const job1Full = await fetchJson<{
      job: {
        id: string
        flowRunId: string
        executorType: string
        executorId: string
        attributedUserId: string | null
      }
    }>(`${server.serverUrl}/api/sandboxes/dispatch/${dispatch1.job.id}`)
    expect(job1Full.job.executorType).toBe('bot')
    expect(job1Full.job.executorId).toBe('bot_local')
    expect(job1Full.job.attributedUserId).toBe('local')
    expect(job1Full.job.flowRunId).toBeTruthy()

    const metrics = await fetchJson<{
      totals: { runs: number; succeeded: number }
      recentRuns: Array<{
        id: string
        executorType: string
        executorId: string
        attributedUserId: string | null
        humanContribution: string | null
        attributionJson: string | null
      }>
    }>(`${server.serverUrl}/api/metrics?executorType=bot`)
    const recordedRun = metrics.recentRuns.find((run) => run.id === job1Full.job.flowRunId)
    await writeJsonArtifact(join(apiOutDir, 'bot-attribution-metrics.json'), {
      job: job1Full.job,
      recordedRun,
      totals: metrics.totals,
    })
    expect(recordedRun).toBeDefined()
    expect(recordedRun?.executorType).toBe('bot')
    expect(recordedRun?.executorId).toBe('bot_local')
    expect(recordedRun?.humanContribution).toBe('autonomous')
    const parsedAttr = recordedRun?.attributionJson
      ? (JSON.parse(recordedRun.attributionJson) as {
          contributors: Array<{
            type: string
            principalId?: string
            userId?: string
            share: number
          }>
        })
      : null
    expect(
      parsedAttr?.contributors.some(
        (c) => c.type === 'bot' && c.principalId === 'bot_local' && c.share === 1,
      ),
    ).toBe(true)
    expect(parsedAttr?.contributors.some((c) => c.type === 'human' && c.userId === 'local')).toBe(
      true,
    )
  }, 30_000)

  it('when running ephemeral --once mode on an empty queue and then on one queued job, then it exits cleanly in both cases', async () => {
    // Stop persistent daemon first so --once owns an empty queue
    await localDaemon?.stop()
    localDaemon = null

    const emptyHome = join(ctx.rootDir, 'once-empty-home')
    await writeRunnerConfigYaml(emptyHome, {
      mux: 'tmux',
      session: `${localTmuxSession}-once`,
      projectsDir: join(emptyHome, 'checkouts'),
      worktreesDir: join(emptyHome, 'worktrees'),
      repos: { DIFFLAB: join(ctx.workspaceDir, 'difflab-e2e') },
    })

    // Act 1: empty queue -> claim_timeout exit 0
    const emptyRes = await ctx.runCli(
      [
        'sandbox',
        'up',
        '--env',
        'local',
        '--url',
        server.serverUrl,
        '--once',
        '--claim-timeout-ms',
        '1000',
        '--name',
        'Ephemeral Empty Worker',
      ],
      { env: { DIFFLAB_HOME: emptyHome }, timeoutMs: 15_000 },
    )

    // Act 2: one queued job -> claim, execute, complete, exit 0
    const onceMarker = join(ctx.workspaceDir, 'once-done.txt')
    const queued = await fetchJson<{ job: { id: string } }>(
      `${server.serverUrl}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceKey: 'DIFFLAB',
          flowName: 'autoreview',
          executionTarget: 'local',
          command: `echo "ONCE_OK" > "${onceMarker}"`,
        }),
      },
    )
    const onceRes = await ctx.runCli(
      [
        'sandbox',
        'up',
        '--env',
        'local',
        '--url',
        server.serverUrl,
        '--once',
        '--claim-timeout-ms',
        '5000',
        '--name',
        'Ephemeral Job Worker',
      ],
      { env: { DIFFLAB_HOME: emptyHome }, timeoutMs: 20_000 },
    )
    const finished = await fetchJson<{ job: { status: string; executorType: string } }>(
      `${server.serverUrl}/api/sandboxes/dispatch/${queued.job.id}`,
    )

    // Assert
    killTmuxSession(`${localTmuxSession}-once`)
    expect(emptyRes.exitCode).toBe(0)
    expect(emptyRes.stdout).toContain('reason=claim_timeout')
    expect(onceRes.exitCode).toBe(0)
    expect(onceRes.stdout).toContain('reason=once_complete')
    expect(finished.job.status).toBe('completed')
    expect(finished.job.executorType).toBe('bot')
    expect((await readFile(onceMarker, 'utf8')).trim()).toBe('ONCE_OK')
  }, 30_000)

  it('when receiving signed GitHub and Linear webhooks, then bad signatures return 401, pings verify, valid events dispatch once with bot attribution and externalAuthorRef, and duplicates are idempotent', async () => {
    // Arrange: create GitHub & Linear integrations + trigger rules
    const ghCreated = await fetchJson<{
      integration: { id: string }
      signingSecret: string
    }>(`${server.serverUrl}/api/webhooks/integrations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'github' }),
    })
    githubIntegrationId = ghCreated.integration.id
    githubSecret = ghCreated.signingSecret

    await fetchJson(`${server.serverUrl}/api/webhooks/integrations/${githubIntegrationId}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceKey: 'DIFFLAB',
        eventType: 'github.pull_request.opened',
        flowName: 'autoreview',
        executionTarget: 'auto',
      }),
    })

    const linCreated = await fetchJson<{
      integration: { id: string }
      signingSecret: string
    }>(`${server.serverUrl}/api/webhooks/integrations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'linear' }),
    })
    linearIntegrationId = linCreated.integration.id
    linearSecret = linCreated.signingSecret

    await fetchJson(`${server.serverUrl}/api/webhooks/integrations/${linearIntegrationId}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceKey: 'DIFFLAB',
        eventType: 'linear.issue.create',
        flowName: 'autospec',
        executionTarget: 'auto',
      }),
    })

    // Act 1: GitHub bad signature -> 401
    const ghPrBody = JSON.stringify({
      action: 'opened',
      sender: { id: 9001, login: 'octodev', email: 'sid@example.com' },
      pull_request: {
        number: 77,
        title: 'Add runner daemon',
        html_url: 'https://github.com/difflab-io/difflab/pull/77',
        draft: false,
        user: { id: 9001, login: 'octodev', email: 'sid@example.com' },
      },
      repository: { full_name: 'difflab-io/difflab' },
    })
    const badSigRes = await fetch(
      `${server.serverUrl}/api/webhooks/github/${githubIntegrationId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
          'x-github-delivery': 'gh-deliv-bad',
          'x-hub-signature-256': 'sha256=deadbeef',
        },
        body: ghPrBody,
      },
    )

    // Act 2: GitHub valid ping -> 200 & verifiedAt
    const ghPingBody = JSON.stringify({ zen: 'Keep it logically awesome.' })
    const pingRes = await fetch(`${server.serverUrl}/api/webhooks/github/${githubIntegrationId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'ping',
        'x-github-delivery': 'gh-deliv-ping',
        'x-hub-signature-256': `sha256=${createHmac('sha256', githubSecret).update(ghPingBody).digest('hex')}`,
      },
      body: ghPingBody,
    })

    // Act 3: GitHub valid pull_request.opened -> 202 dispatched
    const ghSig = `sha256=${createHmac('sha256', githubSecret).update(ghPrBody).digest('hex')}`
    const prRes = await fetch(`${server.serverUrl}/api/webhooks/github/${githubIntegrationId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'gh-deliv-pr-77',
        'x-hub-signature-256': ghSig,
      },
      body: ghPrBody,
    })
    const prJson = (await prRes.json()) as {
      outcome: string
      dispatchJobIds: string[]
    }

    // Act 4: Duplicate GitHub delivery -> 200 duplicate without second job
    const dupRes = await fetch(`${server.serverUrl}/api/webhooks/github/${githubIntegrationId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'gh-deliv-pr-77',
        'x-hub-signature-256': ghSig,
      },
      body: ghPrBody,
    })
    const dupJson = (await dupRes.json()) as { duplicate?: boolean }

    // Act 5: Linear expired timestamp -> 401; valid timestamp -> 202
    const staleLinearBody = JSON.stringify({
      action: 'create',
      type: 'Issue',
      webhookTimestamp: Date.now() - 120_000,
      data: { id: 'lin-1', identifier: 'DIFF-359', title: 'Stale test' },
    })
    const staleLinRes = await fetch(
      `${server.serverUrl}/api/webhooks/linear/${linearIntegrationId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'linear-delivery': 'lin-deliv-stale',
          'linear-signature': createHmac('sha256', linearSecret)
            .update(staleLinearBody)
            .digest('hex'),
        },
        body: staleLinearBody,
      },
    )

    const validLinearBody = JSON.stringify({
      action: 'create',
      type: 'Issue',
      webhookTimestamp: Date.now(),
      actor: { id: 'lin-user-1', name: 'sid-linear', email: 'sid@example.com' },
      data: {
        id: 'lin-2',
        identifier: 'DIFF-359',
        title: 'Local runner daemon',
        url: 'https://linear.app/cloudvoyant/issue/DIFF-359',
      },
    })
    const validLinRes = await fetch(
      `${server.serverUrl}/api/webhooks/linear/${linearIntegrationId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'linear-delivery': 'lin-deliv-valid',
          'linear-signature': createHmac('sha256', linearSecret)
            .update(validLinearBody)
            .digest('hex'),
        },
        body: validLinearBody,
      },
    )
    const validLinJson = (await validLinRes.json()) as {
      outcome: string
      dispatchJobIds: string[]
    }

    const ghJob = prJson.dispatchJobIds[0]
      ? await fetchJson<{
          job: {
            id: string
            executorType: string
            executorId: string
            externalAuthorRef: string | null
          }
        }>(`${server.serverUrl}/api/sandboxes/dispatch/${prJson.dispatchJobIds[0]}`)
      : null
    const linJob = validLinJson.dispatchJobIds[0]
      ? await fetchJson<{
          job: {
            id: string
            executorType: string
            executorId: string
            externalAuthorRef: string | null
          }
        }>(`${server.serverUrl}/api/sandboxes/dispatch/${validLinJson.dispatchJobIds[0]}`)
      : null

    const ghDeliveries = await fetchJson(
      `${server.serverUrl}/api/webhooks/integrations/${githubIntegrationId}/deliveries`,
    )
    const linDeliveries = await fetchJson(
      `${server.serverUrl}/api/webhooks/integrations/${linearIntegrationId}/deliveries`,
    )
    await writeJsonArtifact(join(apiOutDir, 'webhooks-deliveries.json'), {
      badSigStatus: badSigRes.status,
      pingStatus: pingRes.status,
      prStatus: prRes.status,
      prJson,
      ghJob: ghJob?.job ?? null,
      dupStatus: dupRes.status,
      dupJson,
      staleLinearStatus: staleLinRes.status,
      validLinearStatus: validLinRes.status,
      validLinJson,
      linJob: linJob?.job ?? null,
      ghDeliveries,
      linDeliveries,
    })

    // Assert
    expect(badSigRes.status).toBe(401)
    expect(pingRes.status).toBe(200)
    expect(prRes.status).toBe(202)
    expect(prJson.dispatchJobIds.length).toBe(1)
    expect(ghJob?.job.executorType).toBe('bot')
    expect(ghJob?.job.executorId).toBe('bot_local')
    expect(ghJob?.job.externalAuthorRef).toBe('github:octodev')
    expect(dupRes.status).toBe(200)
    expect(dupJson.duplicate).toBe(true)
    expect(staleLinRes.status).toBe(401)
    expect(validLinRes.status).toBe(202)
    expect(validLinJson.dispatchJobIds.length).toBe(1)
    expect(linJob?.job.executorType).toBe('bot')
    expect(linJob?.job.externalAuthorRef).toBe('linear:sid-linear')
  }, 20_000)

  it('when a local daemon crashes mid-job past lease expiry, then the job marks interrupted and manual retry requeues it cleanly', async () => {
    // Configure short local job lease (1000ms) with mark-interrupted policy and use an isolated workspace
    await fetchJson(`${server.serverUrl}/api/sandboxes/policy/local`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        miseToml: '',
        localJobLeaseMs: 1_000,
        localInterruptionPolicy: 'mark-interrupted',
      }),
    })

    const crashHome = join(ctx.rootDir, 'crash-daemon-home')
    await mkdir(crashHome, { recursive: true })
    await writeRunnerConfigYaml(crashHome, {
      mux: 'tmux',
      session: localTmuxSession,
      projectsDir: ctx.workspaceDir,
      worktreesDir: join(ctx.rootDir, 'crash-worktrees'),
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
        '4',
        '--name',
        'Crash Test Laptop',
      ],
      logFile: join(logsOutDir, 'daemon-crash.jsonl'),
    })

    await waitForCondition(async () => {
      const ov = await fetchJson<{
        connectedWorkstations: Array<{ displayName: string; status: string }>
      }>(`${server.serverUrl}/api/sandboxes/overview`)
      return ov.connectedWorkstations.some(
        (w) => w.displayName === 'Crash Test Laptop' && w.status === 'online',
      )
    }, 10_000)

    const dispatched = await fetchJson<{ job: { id: string } }>(
      `${server.serverUrl}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceKey: 'DIFFLAB',
          flowName: 'autoreview',
          executionTarget: 'local',
          command: 'sleep 30',
        }),
      },
    )

    // Wait until job starts running on the daemon, then SIGKILL the daemon abruptly
    await waitForCondition(async () => {
      const res = await fetchJson<{ job: { status: string } }>(
        `${server.serverUrl}/api/sandboxes/dispatch/${dispatched.job.id}`,
      )
      return res.job.status === 'running' || res.job.status === 'claimed'
    }, 10_000)

    crashDaemon.killHard()
    await sleep(1_500)

    // Trigger lease sweep via overview
    const overviewAfterCrash = await fetchJson<{
      unassignedJobs: Array<{ id: string; status: string }>
    }>(`${server.serverUrl}/api/sandboxes/overview`)
    const interruptedJob = overviewAfterCrash.unassignedJobs.find((j) => j.id === dispatched.job.id)

    // Manual retry requeues it cleanly
    const retried = await fetchJson<{ job: { id: string; status: string } }>(
      `${server.serverUrl}/api/sandboxes/dispatch/${dispatched.job.id}/retry`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      },
    )

    // Assert
    expect(interruptedJob?.status).toBe('interrupted')
    expect(retried.job.status).toBe('queued')
  }, 30_000)
})

describe('given Cloud mode (PostgreSQL + local daemon + remote daemon + scoped token + bot_principals attribution)', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'mode-cloud-postgres')
  const apiOutDir = join(modeDir, 'api')
  const logsOutDir = join(modeDir, 'logs')
  const apiToken = 'difflab-cloud-e2e-token'

  let ctx: E2ETestContext
  let server: RunningApiServer
  let localDaemon: SpawnedDaemon | null = null
  let remoteDaemon: SpawnedDaemon | null = null
  let cloudLocalTmuxSession = ''
  let cloudRemoteTmuxSession = ''
  let runnerToken = ''
  let orgId = ''
  const orgSlug = 'acme-cloud-e2e'
  const aliceUserId = '11111111-1111-4111-8111-111111111111'

  const authHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${apiToken}`,
    'x-difflab-user': aliceUserId,
    ...(orgId ? { 'x-difflab-org': orgId } : {}),
    ...extra,
  })

  beforeAll(async () => {
    await mkdir(apiOutDir, { recursive: true })
    await mkdir(logsOutDir, { recursive: true })
    ctx = await createE2EContext('cli', 'runner', 'mode-cloud-postgres')

    const pg = await ctx.startPostgres()
    const s3 = await ctx.startS3Emulator()
    await ctx.runApiMigrate({ DATABASE_URL: pg.connectionString })

    const cloudRepoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'difflab-e2e',
      originUrl: TEST_REPO_URL,
    })

    const db = await DifflabDb.fromConfig({
      dialect: 'postgres',
      connectionString: pg.connectionString,
    })
    await db.users.createUser({
      id: aliceUserId,
      email: 'alice@acme.test',
      displayName: 'Alice',
    })
    const createdOrg = await db.organizations.createOrganization({
      slug: orgSlug,
      name: 'Acme Cloud E2E',
      ownerUserId: aliceUserId,
    })
    orgId = createdOrg.organization.id
    await db.workspaces.createWorkspace('DIFFLAB', 'Difflab', [TEST_REPO_URL], {
      organizationId: orgId,
      userId: aliceUserId,
    })
    await db.attribution.linkExternalIdentity(
      {
        userId: aliceUserId,
        provider: 'github',
        externalUserId: '4242',
        externalHandle: 'alice-gh',
        verifiedEmail: 'alice@acme.test',
      },
      orgId,
    )
    await db.close()

    server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pg.connectionString,
        DIFFLAB_PG_POOL_MAX: '1',
        DIFFLAB_AUTH_PROVIDER: 'token',
        DIFFLAB_API_TOKEN: apiToken,
        DIFFLAB_ORG: orgId,
        DIFFLAB_ENCRYPTION_KEY: DEV_ENCRYPTION_KEY,
        SESSION_SECRET: 'cloud-e2e-session-secret-32-bytes!!',
        DIFFLAB_STORAGE_PROVIDER: 's3',
        DIFFLAB_STORAGE_BUCKET: s3.bucket,
        DIFFLAB_STORAGE_REGION: s3.region,
        DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
        DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
        DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
        DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
      },
    })

    const minted = await fetchJson<{ token: string }>(
      `${server.serverUrl}/api/sandboxes/runners/token`,
      {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ orgSlug, sandboxId: 'cloud-remote-vm-1' }),
      },
    )
    runnerToken = minted.token

    const localHome = join(ctx.rootDir, 'local-home')
    const remoteHome = join(ctx.rootDir, 'remote-home')
    await mkdir(localHome, { recursive: true })
    await mkdir(remoteHome, { recursive: true })
    cloudLocalTmuxSession = `difflab-e2e-cloud-local-${Date.now().toString(36).slice(-5)}`
    cloudRemoteTmuxSession = `difflab-e2e-cloud-remote-${Date.now().toString(36).slice(-5)}`
    await writeRunnerConfigYaml(localHome, {
      mux: 'tmux',
      session: cloudLocalTmuxSession,
      projectsDir: ctx.workspaceDir,
      worktreesDir: join(ctx.rootDir, 'cloud-local-worktrees'),
      repos: { DIFFLAB: cloudRepoDir },
    })
    await writeRunnerConfigYaml(remoteHome, {
      mux: 'tmux',
      session: cloudRemoteTmuxSession,
      projectsDir: ctx.workspaceDir,
      worktreesDir: join(ctx.rootDir, 'cloud-remote-worktrees'),
      repos: { DIFFLAB: cloudRepoDir },
    })

    remoteDaemon = spawnRunnerDaemon({
      apiUrl: server.serverUrl,
      difflabHome: remoteHome,
      cwd: ctx.workspaceDir,
      extraEnv: { DIFFLAB_RUNNER_TOKEN: runnerToken, DIFFLAB_WORKSTATION: '1' },
      args: [
        'sandbox',
        'up',
        '--env',
        'remote',
        '--org',
        orgSlug,
        '--url',
        server.serverUrl,
        '--sandbox-id',
        'cloud-remote-vm-1',
        '--mux',
        'tmux',
        '--max-concurrency',
        '2',
        '--name',
        'Cloud Remote VM',
      ],
      logFile: join(logsOutDir, 'daemon-remote.jsonl'),
    })

    localDaemon = spawnRunnerDaemon({
      apiUrl: server.serverUrl,
      difflabHome: localHome,
      cwd: ctx.workspaceDir,
      extraEnv: { DIFFLAB_API_TOKEN: apiToken, DIFFLAB_USER_ID: aliceUserId, DIFFLAB_ORG: orgId },
      args: [
        'sandbox',
        'up',
        '--env',
        'local',
        '--org',
        orgId,
        '--url',
        server.serverUrl,
        '--mux',
        'tmux',
        '--max-concurrency',
        '1',
        '--name',
        'Alice Cloud Laptop',
      ],
      logFile: join(logsOutDir, 'daemon-local.jsonl'),
    })

    await waitForCondition(async () => {
      const ov = await fetchJson<{
        connectedWorkstations: Array<{ status: string }>
        activeSandboxes: Array<{ status: string }>
      }>(`${server.serverUrl}/api/sandboxes/overview?orgSlug=${encodeURIComponent(orgSlug)}`, {
        headers: authHeaders(),
      })
      return (
        ov.connectedWorkstations.some((w) => w.status === 'online') &&
        ov.activeSandboxes.some((s) => s.status === 'ready' || s.status === 'online')
      )
    }, 20_000)
  }, 45_000)

  afterAll(async () => {
    await localDaemon?.stop()
    await remoteDaemon?.stop()
    killTmuxSession(cloudLocalTmuxSession)
    killTmuxSession(cloudRemoteTmuxSession)
    await ctx?.cleanup()
  })

  it('enforces 403 scoped runner boundary, routes local-first with capacity/offline remote fallback, and records bot_principals + resolved GitHub author attribution', async () => {
    // 1. Scoped runner JWT must get 403 outside runtime /api/sandboxes/runners/* routes (including /token and list)
    const wsRes = await fetch(`${server.serverUrl}/api/workspaces`, {
      headers: { authorization: `Bearer ${runnerToken}` },
    })
    const dispRes = await fetch(`${server.serverUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: { authorization: `Bearer ${runnerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ orgSlug, workspaceKey: 'DIFFLAB', flowName: 'autoreview' }),
    })
    const mintRes = await fetch(`${server.serverUrl}/api/sandboxes/runners/token`, {
      method: 'POST',
      headers: { authorization: `Bearer ${runnerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ orgSlug, sandboxId: 'sandbox-lateral-attempt' }),
    })
    const listRunnersRes = await fetch(
      `${server.serverUrl}/api/sandboxes/runners?orgSlug=${encodeURIComponent(orgSlug)}`,
      { headers: { authorization: `Bearer ${runnerToken}` } },
    )
    await writeJsonArtifact(join(apiOutDir, 'scoped-token-403.json'), {
      workspacesStatus: wsRes.status,
      dispatchStatus: dispRes.status,
      mintRunnerTokenStatus: mintRes.status,
      listRunnersStatus: listRunnersRes.status,
    })
    expect(wsRes.status).toBe(403)
    expect(dispRes.status).toBe(403)
    expect(mintRes.status).toBe(403)
    expect(listRunnersRes.status).toBe(403)

    // 2. Local-first dispatch holds 1/1 slot, then job 2 overflows to remote (local_at_capacity)
    const job1 = await fetchJson<{
      job: { id: string }
      routing: { target: string; reason: string }
    }>(`${server.serverUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        orgSlug,
        workspaceKey: 'DIFFLAB',
        flowName: 'autoreview',
        command: 'sleep 2 && echo CLOUD_LOCAL_OK',
      }),
    })
    await waitForCondition(async () => {
      const ov = await fetchJson<{ connectedWorkstations: Array<{ activeJobs: number }> }>(
        `${server.serverUrl}/api/sandboxes/overview?orgSlug=${encodeURIComponent(orgSlug)}`,
        { headers: authHeaders() },
      )
      return ov.connectedWorkstations.some((w) => w.activeJobs >= 1)
    }, 10_000)

    const job2 = await fetchJson<{
      job: { id: string }
      routing: { target: string; reason: string }
    }>(`${server.serverUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        orgSlug,
        workspaceKey: 'DIFFLAB',
        flowName: 'autoaddress',
        command: 'echo CLOUD_REMOTE_CAP_OK',
      }),
    })
    const done1 = await waitForJobTerminal(server.serverUrl, job1.job.id, authHeaders(), 25_000)
    const done2 = await waitForJobTerminal(server.serverUrl, job2.job.id, authHeaders(), 25_000)

    // 3. Stop local daemon -> offline fallback to remote (local_offline)
    await localDaemon?.stop()
    localDaemon = null
    await sleep(300)

    const job3 = await fetchJson<{
      job: { id: string }
      routing: { target: string; reason: string }
    }>(`${server.serverUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        orgSlug,
        workspaceKey: 'DIFFLAB',
        flowName: 'autoreview',
        command: 'echo CLOUD_REMOTE_OFFLINE_OK',
      }),
    })
    const done3 = await waitForJobTerminal(server.serverUrl, job3.job.id, authHeaders(), 25_000)

    // 4. Signed GitHub webhook resolves linked external author (alice-gh -> user-alice-e2e) with bot_principals executor
    const ghInt = await fetchJson<{ integration: { id: string }; signingSecret: string }>(
      `${server.serverUrl}/api/webhooks/integrations`,
      {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ orgSlug, provider: 'github' }),
      },
    )
    await fetchJson(`${server.serverUrl}/api/webhooks/integrations/${ghInt.integration.id}/rules`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        workspaceKey: 'DIFFLAB',
        eventType: 'github.pull_request.opened',
        flowName: 'autoreview',
        executionTarget: 'auto',
      }),
    })
    const whBody = JSON.stringify({
      action: 'opened',
      sender: { id: 4242, login: 'alice-gh', email: 'alice@acme.test' },
      pull_request: {
        number: 99,
        title: 'Bot attribution test',
        user: { id: 4242, login: 'alice-gh', email: 'alice@acme.test' },
      },
      repository: { full_name: 'difflab-io/difflab' },
    })
    const whRes = await fetch(`${server.serverUrl}/api/webhooks/github/${ghInt.integration.id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'cloud-gh-99',
        'x-hub-signature-256': `sha256=${createHmac('sha256', ghInt.signingSecret).update(whBody).digest('hex')}`,
      },
      body: whBody,
    })
    const whJson = (await whRes.json()) as { dispatchJobIds: string[] }
    const whJob = await fetchJson<{
      job: {
        id: string
        executorType: string
        executorId: string
        attributedUserId: string | null
        externalAuthorRef: string | null
      }
    }>(`${server.serverUrl}/api/sandboxes/dispatch/${whJson.dispatchJobIds[0]}`, {
      headers: authHeaders(),
    })

    // 5. Verify bot_principals metrics recorded on PostgreSQL
    const job2Full = await fetchJson<{
      job: { flowRunId: string; executorType: string; executorId: string }
    }>(`${server.serverUrl}/api/sandboxes/dispatch/${job2.job.id}`, { headers: authHeaders() })
    const botMetrics = await fetchJson<{
      recentRuns: Array<{
        id: string
        executorType: string
        executorId: string
        attributionJson: string | null
        humanContribution: string | null
      }>
    }>(`${server.serverUrl}/api/metrics?orgSlug=${encodeURIComponent(orgSlug)}&executorType=bot`, {
      headers: authHeaders(),
    })
    const remoteRun = botMetrics.recentRuns.find((r) => r.id === job2Full.job.flowRunId)
    await writeJsonArtifact(join(apiOutDir, 'bot-attribution-metrics.json'), {
      job1: job1.routing,
      job2: job2.routing,
      job3: job3.routing,
      whJob: whJob.job,
      remoteRun,
    })

    const cloudArtifacts = await fetchJson<{
      artifacts: Array<{ slug: string; repoSlug: string; status: string | null; fileCount: number }>
    }>(`${server.serverUrl}/api/workspaces/DIFFLAB/artifacts?kind=flow`, {
      headers: authHeaders(),
    })
    await writeJsonArtifact(join(apiOutDir, 'flow-artifacts-cloud.json'), cloudArtifacts)
    const cloudJob1ShortId = job1.job.id
      .replaceAll(/[^a-zA-Z0-9]/g, '')
      .slice(0, 8)
      .toLowerCase()
    const syncedCloudFlow = cloudArtifacts.artifacts.find(
      (a) => a.repoSlug === TEST_REPO_SLUG && a.slug.includes(`autoreview-${cloudJob1ShortId}`),
    )

    expect(job1.routing.target).toBe('local')
    expect(job1.routing.reason).toBe('local_online')
    expect(job2.routing.target).toBe('remote')
    expect(job2.routing.reason).toBe('local_at_capacity')
    expect(job3.routing.target).toBe('remote')
    expect(job3.routing.reason).toBe('local_offline')
    expect(done1.status).toBe('completed')
    expect(done2.status).toBe('completed')
    expect(done3.status).toBe('completed')
    expect(syncedCloudFlow).toBeDefined()
    expect(syncedCloudFlow?.status).toBe('completed')
    expect(syncedCloudFlow?.fileCount).toBeGreaterThanOrEqual(2)
    expect(whRes.status).toBe(202)
    expect(whJob.job.executorType).toBe('bot')
    expect(whJob.job.executorId).toBe(`bot_${orgId}`)
    expect(whJob.job.attributedUserId).toBe(aliceUserId)
    expect(whJob.job.externalAuthorRef).toBe('github:alice-gh')
    expect(remoteRun).toBeDefined()
    expect(remoteRun?.executorType).toBe('bot')
    expect(remoteRun?.executorId).toBe(`bot_${orgId}`)
    expect(remoteRun?.attributionJson).toContain('runner:env=remote')
    expect(remoteRun?.humanContribution).toBe('autonomous')
  }, 45_000)
})

const describeRealHerdr = HAS_HERDR ? describe : describe.skip

describeRealHerdr(
  'given real Herdr CLI on PATH (isolated session + nested linked worktree + .difflab flow recording)',
  () => {
    const modeDir = join(RUNNER_OUTPUTS, 'mode-herdr')
    const apiOutDir = join(modeDir, 'api')
    const logsOutDir = join(modeDir, 'logs')
    const herdrSession = `difflab-e2e-${Date.now().toString(36).slice(-6)}`

    let ctx: E2ETestContext
    let server: RunningApiServer
    let herdrDaemon: SpawnedDaemon | null = null
    let createdWorktreeWorkspaceIds: string[] = []

    beforeAll(async () => {
      await mkdir(apiOutDir, { recursive: true })
      await mkdir(logsOutDir, { recursive: true })
      ctx = await createE2EContext('cli', 'runner', 'mode-herdr')

      const repoDir = await createGitRepository(ctx.workspaceDir, {
        subpath: 'difflab-e2e',
        originUrl: TEST_REPO_URL,
      })
      await writeRunnerConfigYaml(ctx.difflabHome, {
        mux: 'herdr',
        session: herdrSession,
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
          SESSION_SECRET: 'herdr-runner-e2e-session-secret-32chars',
        },
      })

      herdrDaemon = spawnRunnerDaemon({
        apiUrl: server.serverUrl,
        difflabHome: ctx.difflabHome,
        cwd: repoDir,
        args: [
          'sandbox',
          'up',
          '--env',
          'local',
          '--url',
          server.serverUrl,
          '--mux',
          'herdr',
          '--session',
          herdrSession,
          '--max-concurrency',
          '1',
          '--name',
          'Real Herdr Workstation',
        ],
        logFile: join(logsOutDir, 'daemon-herdr.jsonl'),
      })

      await waitForCondition(async () => {
        const ov = await fetchJson<{
          connectedWorkstations: Array<{ status: string; muxBackend: string | null }>
        }>(`${server.serverUrl}/api/sandboxes/overview`)
        return ov.connectedWorkstations.some(
          (w) => w.status === 'online' && w.muxBackend === 'herdr',
        )
      }, 15_000)
    }, 45_000)

    afterAll(async () => {
      await herdrDaemon?.stop()
      for (const wsId of createdWorktreeWorkspaceIds) {
        try {
          execFileSync(
            'herdr',
            [
              '--session',
              herdrSession,
              'worktree',
              'remove',
              '--workspace',
              wsId,
              '--force',
              '--trust-repository',
            ],
            { stdio: 'ignore' },
          )
        } catch {
          // Worktree may already be cleaned.
        }
      }
      try {
        execFileSync('herdr', ['session', 'stop', herdrSession], { stdio: 'ignore' })
      } catch {
        // Session may already be stopped.
      }
      try {
        execFileSync('herdr', ['session', 'delete', herdrSession], { stdio: 'ignore' })
      } catch {
        // Session may already be removed.
      }
      await ctx?.cleanup()
    })

    it('when dispatching a flow to a real Herdr runner, then Herdr creates a nested linked worktree with .difflab symlinked and records FLOW.md + logs.jsonl', async () => {
      const dispatched = await fetchJson<{ job: { id: string } }>(
        `${server.serverUrl}/api/sandboxes/dispatch`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceKey: 'DIFFLAB',
            flowName: 'autoreview',
            command: 'test -L .difflab && echo HERDR_WORKTREE_E2E_OK',
          }),
        },
      )

      const terminal = await waitForJobTerminal(server.serverUrl, dispatched.job.id, {}, 25_000)
      expect(terminal.status).toBe('completed')

      const shortId = dispatched.job.id
        .replaceAll(/[^a-zA-Z0-9]/g, '')
        .slice(0, 8)
        .toLowerCase()
      const rawWsList = execFileSync('herdr', ['--session', herdrSession, 'workspace', 'list'], {
        encoding: 'utf8',
      })
      const parsedWsList = JSON.parse(rawWsList) as {
        result?: {
          workspaces?: Array<{
            workspace_id: string
            label: string
            worktree?: {
              is_linked_worktree?: boolean
              repo_name?: string
            }
          }>
        }
      }
      await writeJsonArtifact(join(apiOutDir, 'herdr-workspaces.json'), parsedWsList)
      const workspaces = parsedWsList.result?.workspaces ?? []
      const parentWs = workspaces.find(
        (w) => w.worktree?.repo_name === 'difflab-e2e' && w.worktree?.is_linked_worktree === false,
      )
      const childWs = workspaces.find(
        (w) => w.worktree?.is_linked_worktree === true && w.label.includes(`autoreview-${shortId}`),
      )
      createdWorktreeWorkspaceIds = childWs ? [childWs.workspace_id] : []

      expect(parentWs).toBeDefined()
      expect(childWs).toBeDefined()
      expect(childWs?.label.startsWith('ok:')).toBe(true)

      const artifacts = await fetchJson<{
        artifacts: Array<{
          slug: string
          repoSlug: string
          status: string | null
          fileCount: number
        }>
      }>(`${server.serverUrl}/api/workspaces/DIFFLAB/artifacts?kind=flow`)
      await writeJsonArtifact(join(apiOutDir, 'flow-artifacts-herdr.json'), artifacts)
      const recorded = artifacts.artifacts.find(
        (a) => a.repoSlug === TEST_REPO_SLUG && a.slug.includes(`autoreview-${shortId}`),
      )
      expect(recorded).toBeDefined()
      expect(recorded?.status).toBe('completed')

      const detail = await fetchJson<{
        artifact: { files: Array<{ relativePath: string; content: string }> }
      }>(
        `${server.serverUrl}/api/workspaces/DIFFLAB/artifacts/flow/${encodeURIComponent(TEST_REPO_SLUG)}/${encodeURIComponent(recorded?.slug ?? '')}`,
      )
      expect(detail.artifact.files.find((f) => f.relativePath === 'logs.jsonl')?.content).toContain(
        'HERDR_WORKTREE_E2E_OK',
      )
    }, 35_000)
  },
)

describe('given strict Difflab checkout isolation and same-branch queueing', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'branch-isolation-and-queue')
  const apiOutDir = join(modeDir, 'api')
  const logsOutDir = join(modeDir, 'logs')
  const daemonLogFile = join(logsOutDir, 'daemon-debug.log')

  let ctx: E2ETestContext
  let server: RunningApiServer
  let daemon: SpawnedDaemon | null = null
  let tmuxSession = ''
  let daemonHome = ''
  let bareOrigin = ''
  let userCheckout = ''

  beforeAll(async () => {
    ctx = await createE2EContext('cli', 'runner', 'branch-isolation-and-queue')
    await mkdir(apiOutDir, { recursive: true })
    await mkdir(logsOutDir, { recursive: true })

    // Create a bare origin repo and a separate human checkout on feature/diff-555 with uncommitted edits.
    bareOrigin = join(ctx.rootDir, 'demo-repo.git')
    userCheckout = join(ctx.rootDir, 'user-projects', 'demo-repo')
    await mkdir(join(ctx.rootDir, 'user-projects'), { recursive: true })
    execFileSync('git', ['init', '--bare', '-b', 'main', bareOrigin], { stdio: 'ignore' })
    execFileSync('git', ['clone', bareOrigin, userCheckout], { stdio: 'ignore' })
    execFileSync('git', ['-C', userCheckout, 'config', 'user.email', 'dev@example.com'])
    execFileSync('git', ['-C', userCheckout, 'config', 'user.name', 'Dev User'])
    await writeFile(join(userCheckout, 'README.md'), '# Demo\n', 'utf8')
    execFileSync('git', ['-C', userCheckout, 'add', '.'])
    execFileSync('git', ['-C', userCheckout, 'commit', '-m', 'init main'], { stdio: 'ignore' })
    execFileSync('git', ['-C', userCheckout, 'push', '-u', 'origin', 'main'], { stdio: 'ignore' })

    execFileSync('git', ['-C', userCheckout, 'checkout', '-b', 'feature/diff-555'], {
      stdio: 'ignore',
    })
    await writeFile(join(userCheckout, 'feature.txt'), 'feature-diff-555-content\n', 'utf8')
    execFileSync('git', ['-C', userCheckout, 'add', 'feature.txt'])
    execFileSync('git', ['-C', userCheckout, 'commit', '-m', 'add feature-diff-555'], {
      stdio: 'ignore',
    })
    execFileSync('git', ['-C', userCheckout, 'push', '-u', 'origin', 'feature/diff-555'], {
      stdio: 'ignore',
    })
    // Leave local uncommitted work in the human checkout that must never be disturbed.
    await writeFile(join(userCheckout, 'dirty.txt'), 'USER_UNCOMMITTED_WORK\n', 'utf8')

    daemonHome = join(ctx.rootDir, 'isolated-daemon-home')
    tmuxSession = `difflab-iso-${process.pid}-${Date.now().toString(36)}`
    await mkdir(daemonHome, { recursive: true })
    // Configure mux/session only — intentionally leave projectsDir/worktreesDir at defaults
    // (~/.difflab/checkouts & ~/.difflab/worktrees -> scoped to DIFFLAB_HOME) and NO repos mapping.
    await writeFile(
      join(daemonHome, 'config.yaml'),
      ['runner:', '  mux: tmux', `  session: ${tmuxSession}`, '  maxConcurrency: 2', ''].join('\n'),
      'utf8',
    )

    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    try {
      await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
      await db.workspaces.createWorkspace('DEMO', 'Demo Isolation Workspace')
    } finally {
      await db.close()
    }

    server = await ctx.startApiServer({
      mode: 'local',
      env: {
        DIFFLAB_ENCRYPTION_KEY: DEV_ENCRYPTION_KEY,
        SESSION_SECRET: 'local-runner-e2e-session-secret-32chars',
      },
    })
    daemon = spawnRunnerDaemon({
      apiUrl: server.serverUrl,
      difflabHome: daemonHome,
      cwd: userCheckout,
      args: [
        'sandbox',
        'up',
        '--env',
        'local',
        '--url',
        server.serverUrl,
        '--mux',
        'tmux',
        '--session',
        tmuxSession,
        '--max-concurrency',
        '2',
        '--name',
        'Isolated Checkout Runner',
      ],
      logFile: daemonLogFile,
    })

    await waitForCondition(async () => {
      const ov = await fetchJson<{
        connectedWorkstations: Array<{ status: string; displayName: string }>
      }>(`${server.serverUrl}/api/sandboxes/overview`)
      return ov.connectedWorkstations.some(
        (w) => w.status === 'online' && w.displayName === 'Isolated Checkout Runner',
      )
    }, 15_000)
  }, 45_000)

  afterAll(async () => {
    await daemon?.stop()
    killTmuxSession(tmuxSession)
    await ctx?.cleanup()
  })

  it('when two flows dispatch concurrently on the same PR branch, then Difflab runs in isolated <DIFFLAB_HOME>/checkouts, queues job 2 behind job 1, reuses the branch worktree, and proves all steps in debug logs', async () => {
    // Arrange
    const timelineFile = join(apiOutDir, 'timeline.jsonl')
    await rm(timelineFile, { force: true })

    const makeTimelineCommand = (label: string, sleepSec: number): string =>
      [
        `START_MS="$(bun -e 'console.log(Date.now())')"`,
        `BRANCH="$(git rev-parse --abbrev-ref HEAD)"`,
        `HAS_FEATURE="$(test -f feature.txt && echo yes || echo no)"`,
        `HAS_DIRTY="$(test -f dirty.txt && echo yes || echo no)"`,
        `printf '{"event":"start","label":"%s","ts":%s,"pwd":"%s","branch":"%s","hasFeature":"%s","hasDirty":"%s"}\\n' ${JSON.stringify(label)} "$START_MS" "$PWD" "$BRANCH" "$HAS_FEATURE" "$HAS_DIRTY" >> ${JSON.stringify(timelineFile)}`,
        ...(sleepSec > 0 ? [`sleep ${sleepSec}`] : []),
        `END_MS="$(bun -e 'console.log(Date.now())')"`,
        `printf '{"event":"end","label":"%s","ts":%s,"pwd":"%s","branch":"%s"}\\n' ${JSON.stringify(label)} "$END_MS" "$PWD" "$BRANCH" >> ${JSON.stringify(timelineFile)}`,
      ].join(' && ')

    // Act — dispatch job 1 (holds feature/diff-555 for 2s) and immediately dispatch job 2 on the same branch
    const job1Res = await fetchJson<{ job: { id: string; branchName: string | null } }>(
      `${server.serverUrl}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceKey: 'DEMO',
          flowName: 'autospec',
          repoUrl: bareOrigin,
          branchName: 'feature/diff-555',
          command: makeTimelineCommand('job1', 2),
        }),
      },
    )
    const job2Res = await fetchJson<{ job: { id: string; branchName: string | null } }>(
      `${server.serverUrl}/api/sandboxes/dispatch`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceKey: 'DEMO',
          flowName: 'autoreview',
          repoUrl: bareOrigin,
          branchName: 'feature/diff-555',
          command: makeTimelineCommand('job2', 0),
        }),
      },
    )

    expect(job1Res.job.branchName).toBe('feature/diff-555')
    expect(job2Res.job.branchName).toBe('feature/diff-555')

    const [t1, t2] = await Promise.all([
      waitForJobTerminal(server.serverUrl, job1Res.job.id, {}, 30_000),
      waitForJobTerminal(server.serverUrl, job2Res.job.id, {}, 30_000),
    ])
    expect(t1.status).toBe('completed')
    expect(t2.status).toBe('completed')

    // Assert — parse per-job timeline and verify strict checkout isolation + FIFO branch serialization
    const rawTimeline = await readFile(timelineFile, 'utf8')
    const entries = rawTimeline
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as {
            event: 'start' | 'end'
            label: string
            ts: number
            pwd: string
            branch: string
            hasFeature?: string
            hasDirty?: string
          },
      )
    const job1Start = entries.find((e) => e.label === 'job1' && e.event === 'start')
    const job1End = entries.find((e) => e.label === 'job1' && e.event === 'end')
    const job2Start = entries.find((e) => e.label === 'job2' && e.event === 'start')
    const job2End = entries.find((e) => e.label === 'job2' && e.event === 'end')

    expect(job1Start).toBeDefined()
    expect(job1End).toBeDefined()
    expect(job2Start).toBeDefined()
    expect(job2End).toBeDefined()

    // 1. Both ran on exact branch feature/diff-555 from isolated checkouts/worktrees (never user-projects)
    const isolatedCheckoutDir = join(daemonHome, 'checkouts', 'demo-repo')
    const isolatedWorktreesRoot = join(daemonHome, 'worktrees', 'demo-repo')
    expect(existsSync(join(isolatedCheckoutDir, '.git'))).toBe(true)
    expect(job1Start?.branch).toBe('feature/diff-555')
    expect(job2Start?.branch).toBe('feature/diff-555')
    expect(job1Start?.hasFeature).toBe('yes')
    expect(job2Start?.hasFeature).toBe('yes')
    expect(job1Start?.hasDirty).toBe('no')
    expect(job2Start?.hasDirty).toBe('no')
    expect(job1Start?.pwd.startsWith(isolatedWorktreesRoot)).toBe(true)
    expect(job1Start?.pwd.startsWith(userCheckout)).toBe(false)

    // 2. Job 2 waited strictly until Job 1 finished and reused Job 1's isolated worktree
    expect(job2Start!.ts).toBeGreaterThanOrEqual(job1End!.ts)
    expect(job2Start?.pwd).toBe(job1Start?.pwd)

    // 3. Human checkout and dirty uncommitted work remain 100% untouched
    expect(await readFile(join(userCheckout, 'dirty.txt'), 'utf8')).toBe('USER_UNCOMMITTED_WORK\n')
    expect(
      execFileSync('git', ['-C', userCheckout, 'rev-parse', '--abbrev-ref', 'HEAD'], {
        encoding: 'utf8',
      }).trim(),
    ).toBe('feature/diff-555')

    // 4. Retained daemon debug log proves isolated checkout, branch lock queueing, dequeue, and worktree reuse
    await waitForCondition(async () => {
      const logText = await readFile(daemonLogFile, 'utf8').catch(() => '')
      return logText.includes('Reusing existing branch worktree in mux session')
    }, 5_000)
    const daemonDebugLog = await readFile(daemonLogFile, 'utf8')
    expect(daemonDebugLog).toContain('Resolved isolated Difflab checkout')
    expect(daemonDebugLog).toContain('Resolved job branch and lock key')
    expect(daemonDebugLog).toContain('Queued flow on busy branch until active run finishes')
    expect(daemonDebugLog).toContain('Dequeued flow for branch after active run finished')
    expect(daemonDebugLog).toContain('Reusing existing branch worktree in mux session')
    expect(daemonDebugLog).toContain('Launched flow in isolated mux target')

    await writeJsonArtifact(join(apiOutDir, 'verification-summary.json'), {
      isolatedCheckoutDir,
      isolatedWorktreesRoot,
      userCheckout,
      job1Id: job1Res.job.id,
      job2Id: job2Res.job.id,
      timeline: entries,
      daemonDebugLogFile: daemonLogFile,
    })
  }, 45_000)
})

const describeSelfHosted = SELF_HOSTED.enabled ? describe : describe.skip

describeSelfHosted(
  'given Mode 1: Docker self-hosted Difflab stack (local + remote daemons)',
  () => {
    const modeDir = join(RUNNER_OUTPUTS, 'mode-docker')
    const apiOutDir = join(modeDir, 'api')
    const logsOutDir = join(modeDir, 'logs')

    let ctx: E2ETestContext
    let localDaemon: SpawnedDaemon | null = null
    let remoteDaemon: SpawnedDaemon | null = null
    let runnerToken = ''

    const authHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
      authorization: `Bearer ${SELF_HOSTED.token}`,
      ...(SELF_HOSTED.userId ? { 'x-difflab-user': SELF_HOSTED.userId } : {}),
      ...extra,
    })

    beforeAll(async () => {
      await mkdir(apiOutDir, { recursive: true })
      await mkdir(logsOutDir, { recursive: true })
      ctx = await createE2EContext('cli', 'runner', 'mode-docker')

      // Mint scoped remote runner token
      const minted = await fetchJson<{ token: string; sandboxId: string }>(
        `${SELF_HOSTED.url}/api/sandboxes/runners/token`,
        {
          method: 'POST',
          headers: authHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({ orgSlug: SELF_HOSTED.org, sandboxId: 'docker-e2e-sandbox' }),
        },
      )
      runnerToken = minted.token

      const localHome = join(ctx.rootDir, 'local-home')
      const remoteHome = join(ctx.rootDir, 'remote-home')
      await mkdir(localHome, { recursive: true })
      await mkdir(remoteHome, { recursive: true })

      // Boot remote daemon with scoped token + local daemon with user token (maxConcurrency=1)
      remoteDaemon = spawnRunnerDaemon({
        apiUrl: SELF_HOSTED.url,
        difflabHome: remoteHome,
        cwd: ctx.workspaceDir,
        extraEnv: {
          DIFFLAB_RUNNER_TOKEN: runnerToken,
          DIFFLAB_WORKSTATION: '1',
        },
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
          'docker-e2e-sandbox',
          '--mux',
          'tmux',
          '--max-concurrency',
          '2',
          '--name',
          'Docker Remote Sandbox',
        ],
        logFile: join(logsOutDir, 'daemon-remote.jsonl'),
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
          'Alice Docker Laptop',
        ],
        logFile: join(logsOutDir, 'daemon-local.jsonl'),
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

      const overview = await fetchJson(
        `${SELF_HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(SELF_HOSTED.org)}`,
        { headers: authHeaders() },
      )
      await writeJsonArtifact(join(apiOutDir, 'overview-local.json'), overview)
    }, 45_000)

    afterAll(async () => {
      await localDaemon?.stop()
      await remoteDaemon?.stop()
      await ctx?.cleanup()
    })

    it('enforces 403 scope boundary when a sandbox_runner JWT calls routes outside /api/sandboxes/runners/*', async () => {
      const workspacesRes = await fetch(`${SELF_HOSTED.url}/api/workspaces`, {
        headers: { authorization: `Bearer ${runnerToken}` },
      })
      const dispatchRes = await fetch(`${SELF_HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${runnerToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autoreview',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'scoped-token-403.json'), {
        workspacesStatus: workspacesRes.status,
        dispatchStatus: dispatchRes.status,
      })
      expect(workspacesRes.status).toBe(403)
      expect(dispatchRes.status).toBe(403)
    })

    it('routes local-first, falls back to remote on capacity overflow, and falls back to remote when local disconnects', async () => {
      // 1. Local online -> routes local_online and holds slot for ~2s
      const job1 = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${SELF_HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autoreview',
          command: 'sleep 2 && echo LOCAL_DOCKER_JOB1',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-local.json'), job1)

      // Wait briefly so local runner has claimed job 1 (1/1 busy)
      await waitForCondition(async () => {
        const ov = await fetchJson<{
          connectedWorkstations: Array<{ activeJobs: number }>
        }>(
          `${SELF_HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(SELF_HOSTED.org)}`,
          {
            headers: authHeaders(),
          },
        )
        return ov.connectedWorkstations.some((w) => w.activeJobs >= 1)
      }, 10_000)

      // 2. While local is 1/1 busy -> falls back to remote (local_at_capacity)
      const job2 = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${SELF_HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autoaddress',
          command: 'echo REMOTE_CAP_FALLBACK_OK',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-fallback-capacity.json'), job2)

      const fallbackOv = await fetchJson(
        `${SELF_HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(SELF_HOSTED.org)}`,
        { headers: authHeaders() },
      )
      await writeJsonArtifact(join(apiOutDir, 'overview-remote-fallback.json'), fallbackOv)

      const done1 = await waitForJobTerminal(SELF_HOSTED.url, job1.job.id, authHeaders(), 25_000)
      const done2 = await waitForJobTerminal(SELF_HOSTED.url, job2.job.id, authHeaders(), 25_000)

      // 3. Stop local daemon -> offline fallback to remote (local_offline)
      await localDaemon?.stop()
      localDaemon = null
      await sleep(400)

      const job3 = await fetchJson<{
        job: { id: string }
        routing: { target: string; reason: string }
      }>(`${SELF_HOSTED.url}/api/sandboxes/dispatch`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          orgSlug: SELF_HOSTED.org,
          workspaceKey: SELF_HOSTED.workspace,
          flowName: 'autoreview',
          command: 'echo REMOTE_OFFLINE_FALLBACK_OK',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-fallback-offline.json'), job3)
      const done3 = await waitForJobTerminal(SELF_HOSTED.url, job3.job.id, authHeaders(), 25_000)

      expect(job1.routing.target).toBe('local')
      expect(job1.routing.reason).toBe('local_online')
      expect(job2.routing.target).toBe('remote')
      expect(job2.routing.reason).toBe('local_at_capacity')
      expect(job3.routing.target).toBe('remote')
      expect(job3.routing.reason).toBe('local_offline')
      expect(done1.status).toBe('completed')
      expect(done2.status).toBe('completed')
      expect(done3.status).toBe('completed')

      // Verify cloud PostgreSQL bot_principals attribution on completed local and remote fallback runs
      const job2Detail = await fetchJson<{
        job: {
          id: string
          flowRunId: string
          executorType: string
          executorId: string
        }
      }>(`${SELF_HOSTED.url}/api/sandboxes/dispatch/${job2.job.id}`, { headers: authHeaders() })
      expect(job2Detail.job.executorType).toBe('bot')
      expect(job2Detail.job.executorId.startsWith('bot_')).toBe(true)

      const botMetrics = await fetchJson<{
        recentRuns: Array<{
          id: string
          executorType: string
          executorId: string
          executionEnvironment: string
          humanContribution: string | null
        }>
      }>(
        `${SELF_HOSTED.url}/api/metrics?orgSlug=${encodeURIComponent(SELF_HOSTED.org)}&executorType=bot`,
        { headers: authHeaders() },
      )
      const remoteRun = botMetrics.recentRuns.find((r) => r.id === job2Detail.job.flowRunId)
      await writeJsonArtifact(join(apiOutDir, 'bot-attribution-metrics.json'), {
        job: job2Detail.job,
        remoteRun,
      })
      expect(remoteRun).toBeDefined()
      expect(remoteRun?.executorType).toBe('bot')
      expect(remoteRun?.executorId).toBe(job2Detail.job.executorId)
      expect(remoteRun?.executionEnvironment).toBe('remote_sandbox')
      expect(remoteRun?.humanContribution).toBe('autonomous')
    }, 45_000)
  },
)

const describeHosted = HOSTED.enabled ? describe : describe.skip

describeHosted('given Mode 3: hosted difflab-io deployment', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'mode-hosted')
  const apiOutDir = join(modeDir, 'api')
  const logsOutDir = join(modeDir, 'logs')
  const runSuffix = Date.now().toString(36).slice(-6)
  const hostedTmuxSession = `difflab-e2e-hosted-tmux-${runSuffix}`
  const hostedHerdrSession = `difflab-e2e-hosted-${runSuffix}`
  const tmuxRunnerName = `Hosted E2E Tmux ${runSuffix}`
  const herdrRunnerName = `Hosted E2E Herdr ${runSuffix}`

  let ctx: E2ETestContext
  let localDaemon: SpawnedDaemon | null = null
  let herdrDaemon: SpawnedDaemon | null = null
  const registeredRunnerIds = new Set<string>()

  const hostedHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${HOSTED.token}`,
    ...(HOSTED.bypassHeader && HOSTED.bypassValue
      ? { [HOSTED.bypassHeader]: HOSTED.bypassValue }
      : {}),
    ...extra,
  })

  const hostedDaemonEnv = (): Record<string, string> => ({
    DIFFLAB_API_TOKEN: HOSTED.token,
    ...(HOSTED.bypassHeader && HOSTED.bypassValue
      ? {
          DIFFLAB_E2E_BYPASS_HEADER: HOSTED.bypassHeader,
          DIFFLAB_E2E_BYPASS_VALUE: HOSTED.bypassValue,
        }
      : {}),
  })

  const buildHostedUpArgs = (
    mux: 'tmux' | 'herdr',
    session: string,
    displayName: string,
  ): string[] => [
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
    mux,
    '--session',
    session,
    '--max-concurrency',
    '1',
    '--name',
    displayName,
  ]

  beforeAll(async () => {
    await mkdir(apiOutDir, { recursive: true })
    await mkdir(logsOutDir, { recursive: true })
    ctx = await createE2EContext('cli', 'runner', 'mode-hosted')
  }, 30_000)

  afterAll(async () => {
    await localDaemon?.stop()
    await herdrDaemon?.stop()
    killTmuxSession(hostedTmuxSession)
    if (HAS_HERDR) {
      cleanupHerdrSession(hostedHerdrSession)
    }
    if (registeredRunnerIds.size > 0) {
      await sleep(300)
      for (const runnerId of registeredRunnerIds) {
        await dismissHostedRunner(HOSTED.url, runnerId, hostedHeaders())
      }
    }
    await ctx?.cleanup()
  })

  it('registers local tmux daemon against hosted difflab-io (over WSS when configured) and completes a dispatched job', async () => {
    const home = join(ctx.rootDir, 'hosted-tmux-home')
    await mkdir(home, { recursive: true })
    localDaemon = spawnRunnerDaemon({
      apiUrl: HOSTED.url,
      difflabHome: home,
      cwd: ctx.workspaceDir,
      extraEnv: hostedDaemonEnv(),
      args: buildHostedUpArgs('tmux', hostedTmuxSession, tmuxRunnerName),
      logFile: join(logsOutDir, 'daemon-local.jsonl'),
    })

    try {
      const runnerId = await waitForHostedRunnerOnline(
        HOSTED.url,
        HOSTED.org,
        tmuxRunnerName,
        hostedHeaders(),
        25_000,
      )
      registeredRunnerIds.add(runnerId)

      const overview = await fetchJson(
        `${HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(HOSTED.org)}`,
        { headers: hostedHeaders() },
      )
      await writeJsonArtifact(join(apiOutDir, 'overview-local.json'), overview)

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
          executionTarget: 'local',
          command: 'echo HOSTED_RUNNER_OK',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-local.json'), dispatched)
      const done = await waitForJobTerminal(HOSTED.url, dispatched.job.id, hostedHeaders(), 30_000)
      expect(dispatched.routing.target).toBe('local')
      expect(done.status).toBe('completed')
    } finally {
      await localDaemon?.stop()
      localDaemon = null
    }
  }, 60_000)

  const itHerdr = HAS_HERDR ? it : it.skip

  itHerdr(
    'registers local Herdr daemon against hosted difflab-io with mode-0600 env.sh isolation and completes a dispatched job',
    async () => {
      const herdrHome = join(ctx.rootDir, 'hosted-herdr-home')
      await mkdir(herdrHome, { recursive: true })
      herdrDaemon = spawnRunnerDaemon({
        apiUrl: HOSTED.url,
        difflabHome: herdrHome,
        cwd: ctx.workspaceDir,
        extraEnv: hostedDaemonEnv(),
        args: buildHostedUpArgs('herdr', hostedHerdrSession, herdrRunnerName),
        logFile: join(logsOutDir, 'daemon-herdr.jsonl'),
      })

      try {
        const runnerId = await waitForHostedRunnerOnline(
          HOSTED.url,
          HOSTED.org,
          herdrRunnerName,
          hostedHeaders(),
          25_000,
        )
        registeredRunnerIds.add(runnerId)

        const overview = await fetchJson(
          `${HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(HOSTED.org)}`,
          { headers: hostedHeaders() },
        )
        await writeJsonArtifact(join(apiOutDir, 'overview-herdr.json'), overview)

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
            command: 'echo HOSTED_HERDR_OK',
          }),
        })
        await writeJsonArtifact(join(apiOutDir, 'dispatch-herdr.json'), dispatched)
        const done = await waitForJobTerminal(
          HOSTED.url,
          dispatched.job.id,
          hostedHeaders(),
          45_000,
        )
        expect(dispatched.routing.target).toBe('local')
        expect(done.status).toBe('completed')

        // Verify mode-0600 env.sh was written locally instead of inlining secrets into Herdr PTY input
        const envFile = join(herdrHome, 'runners', 'jobs', dispatched.job.id, 'env.sh')
        const envStat = await stat(envFile)
        expect(envStat.mode & 0o777).toBe(0o600)
      } finally {
        await herdrDaemon?.stop()
        herdrDaemon = null
      }
    },
    90_000,
  )

  const itGceLive = HOSTED.gceLive ? it : it.skip

  itGceLive(
    'dispatches a remote flow to a live GCE sandbox on hosted difflab-io and waits for completion',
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
          command: 'echo HOSTED_GCE_REMOTE_OK',
        }),
      })
      await writeJsonArtifact(join(apiOutDir, 'dispatch-remote.json'), dispatched)
      expect(dispatched.routing.target).toBe('remote')

      const done = await waitForJobTerminal(HOSTED.url, dispatched.job.id, hostedHeaders(), 360_000)
      const overview = await fetchJson(
        `${HOSTED.url}/api/sandboxes/overview?orgSlug=${encodeURIComponent(HOSTED.org)}`,
        { headers: hostedHeaders() },
      )
      await writeJsonArtifact(join(apiOutDir, 'overview-remote.json'), overview)
      expect(done.status).toBe('completed')
    },
    420_000,
  )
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
  readonly logFile: string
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
    killHard() {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already gone.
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
          // Already exited.
        }
      }
      await flush()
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
    await sleep(150)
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

async function writeJsonArtifact(path: string, data: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

function hasBinaryOnPath(bin: string): boolean {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function killTmuxSession(session: string): void {
  if (!session) return
  try {
    execFileSync('tmux', ['kill-session', '-t', session], { stdio: 'ignore' })
  } catch {
    // Tmux or session may not exist.
  }
}

function cleanupHerdrSession(session: string): void {
  if (!session) return
  try {
    execFileSync('herdr', ['session', 'stop', session], { stdio: 'ignore' })
  } catch {
    // Session may already be stopped.
  }
  try {
    execFileSync('herdr', ['session', 'delete', session], { stdio: 'ignore' })
  } catch {
    // Session may already be removed.
  }
}

async function waitForHostedRunnerOnline(
  baseUrl: string,
  orgSlug: string,
  displayName: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<string> {
  let matchedRunnerId = ''
  await waitForCondition(async () => {
    const ov = await fetchJson<{
      connectedWorkstations: Array<{
        id: string
        runnerId: string | null
        displayName: string
        status: string
      }>
    }>(`${baseUrl}/api/sandboxes/overview?orgSlug=${encodeURIComponent(orgSlug)}`, { headers })
    const match = ov.connectedWorkstations.find(
      (w) => w.displayName === displayName && w.status === 'online',
    )
    if (match) {
      matchedRunnerId = match.runnerId ?? match.id
      return true
    }
    return false
  }, timeoutMs)
  return matchedRunnerId
}

async function dismissHostedRunner(
  baseUrl: string,
  runnerId: string,
  headers: Record<string, string>,
): Promise<void> {
  try {
    await fetch(`${baseUrl}/api/sandboxes/runners/${encodeURIComponent(runnerId)}`, {
      method: 'DELETE',
      headers,
    })
  } catch {
    // Best-effort cleanup of temporary E2E runner rows.
  }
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

void rm
void REPO_ROOT
