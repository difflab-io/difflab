import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveHarnessEntryConfig } from 'diffagent-agent-gateway'
import {
  defaultUserConfig,
  readUserConfig,
  resolveDifflabPaths,
  userConfigPath,
  writeUserConfig,
  type CodingHarnessKind,
  type DifflabConfig,
  type HarnessPostRunMode,
  type RunnerEnvironment,
  type UserConfig,
} from 'difflab-config'
import type { MuxBackend } from 'difflab-db'
import {
  cleanFinishedRunnerWindows,
  isProcessAlive,
  readRunnerPidState,
  readRunnerRuntimeState,
  SandboxRunnerDaemon,
  stopDetachedRunner,
  type RunnerPidState,
  type RunnerRuntimeState,
  type SandboxRunnerDaemonOptions,
  type SandboxRunnerDaemonResult,
} from './daemon.js'
import {
  HarnessOrchestrator,
  type HarnessOrchestratorRunOptions,
  type HarnessOrchestratorRunResult,
} from './harness/orchestrator.js'
import { createMuxAdapter, normalizeMuxSession, shellQuote } from './mux/adapter.js'

// Constants -------------------------------------------------------------------
/** Dedicated session name used when running Difflab flows on local developer workstations. */
export const LOCAL_HERDR_SANDBOX_SESSION = 'difflab-flows'

// Types -----------------------------------------------------------------------
/** Supported coding agent CLIs for autonomous flow execution. */
export type FlowAgentKind = CodingHarnessKind

/** Dependencies injected into `SandboxService`. */
export type SandboxServiceOptions = {
  readonly config?: DifflabConfig
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fetchImpl?: typeof fetch
}

/** Options for running a flow locally (`host` worktree via `herdr` or `tmux`). */
export type DispatchFlowToSandboxOptions = {
  readonly flowName: string
  readonly command: string
  readonly cwd: string
  readonly muxBackend: MuxBackend
  readonly home?: string
  readonly syncCommand?: string
}

/** Execution summary returned by `SandboxService.dispatchFlow` / `dispatchFlowToSandbox`. */
export type DispatchFlowToSandboxResult = {
  readonly flowDir: string
  readonly flowFile: string
  readonly executionLine: string
  readonly session: string
  readonly syncEnabled?: boolean
}

/** Options for queuing a flow through the control-plane `/api/sandboxes/dispatch` API. */
export type DispatchFlowQueueOptions = {
  readonly flowName: string
  readonly workspaceKey: string
  readonly prompt?: string
  readonly command?: string
  readonly repoUrl?: string
  readonly branchName?: string
  readonly executionTarget?: 'auto' | 'local' | 'remote'
  readonly targetUserId?: string
  readonly parentFlowRunId?: string
  readonly muxBackend?: MuxBackend
  readonly orgSlug?: string
  readonly apiUrl?: string
  readonly token?: string
}

/** Response returned by `SandboxService.dispatchToQueue`. */
export type DispatchFlowQueueResult = {
  readonly job: {
    readonly id: string
    readonly status: string
    readonly assignedTarget: 'local' | 'remote'
    readonly flowName: string
  }
  readonly routing: {
    readonly target: 'local' | 'remote'
    readonly reason: string
    readonly runnerId?: string
    readonly sandboxId?: string
  }
}

/** Local runner status snapshot returned by `SandboxService.status`. */
export type SandboxStatusSnapshot = {
  readonly running: boolean
  readonly pidState: RunnerPidState | null
  readonly runtimeState: RunnerRuntimeState | null
  readonly userConfig: UserConfig
  readonly attachCommand: string
}

/** Partial updates accepted by `SandboxService.updateConfig`. */
export type SandboxConfigUpdateInput = {
  readonly maxConcurrency?: number
  readonly mux?: MuxBackend
  readonly session?: string
  readonly projectsDir?: string
  readonly agent?: CodingHarnessKind
  readonly postRun?: HarnessPostRunMode
  readonly environment?: RunnerEnvironment
}

// API -------------------------------------------------------------------------
/** Class-based local sandbox runner and harness service shared by `apps/difflab-cli`. */
export class SandboxService {
  private readonly config?: DifflabConfig
  private readonly home?: string
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchImpl: typeof fetch

  private constructor(options: SandboxServiceOptions) {
    this.config = options.config
    this.home = options.home
    this.env = options.env ?? process.env
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  /** Construct a `SandboxService` with injected CLI dependencies. */
  static withOptions(options: SandboxServiceOptions = {}): SandboxService {
    return new SandboxService(options)
  }

  /** Run the outbound HTTP/SSE `SandboxRunnerDaemon` in the foreground (persistent or `--once` ephemeral). */
  async up(
    options: Omit<SandboxRunnerDaemonOptions, 'apiUrl' | 'home' | 'env' | 'fetchImpl'> & {
      readonly apiUrl?: string
    } = {},
  ): Promise<SandboxRunnerDaemonResult> {
    const apiUrl = await this.resolveDaemonApiUrl(options.apiUrl)
    const token =
      options.token ??
      this.env.SANDBOX_BOOTSTRAP_TOKEN?.trim() ??
      this.env.DIFFLAB_RUNNER_TOKEN?.trim() ??
      this.config?.remote?.token ??
      this.env.DIFFLAB_API_TOKEN?.trim()
    const orgSlug =
      options.orgSlug ?? this.config?.remote?.organizationId ?? this.env.DIFFLAB_ORG?.trim()
    const sandboxId = options.sandboxId ?? this.env.DIFFLAB_SANDBOX_ID?.trim() ?? null

    const daemon = await SandboxRunnerDaemon.create({
      ...options,
      apiUrl,
      sandboxId,
      token: token || undefined,
      orgSlug: orgSlug || undefined,
      home: this.home,
      env: this.env,
      fetchImpl: this.fetchImpl,
    })
    return await daemon.run()
  }

  /** Stop a detached background runner daemon recorded in `$DIFFLAB_HOME/runner.json`, optionally cleaning finished tabs. */
  async down(options: { readonly clean?: boolean } = {}): Promise<{
    readonly stopped: boolean
    readonly pid?: number
    readonly closedWindows: string[]
  }> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const pidState = await readRunnerPidState(paths.root)
    const result = await stopDetachedRunner(paths.root)
    let closedWindows: string[] = []
    if (options.clean) {
      const cleaned = await this.clean({
        removeWorktrees: false,
        muxBackend: pidState?.muxBackend,
        session: pidState?.muxSession,
      })
      closedWindows = cleaned.closedWindows
    }
    return { ...result, closedWindows }
  }

  /** Read local daemon PID state, runtime jobs, user config, and mux attach command. */
  async status(): Promise<SandboxStatusSnapshot> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const userConfig = await readUserConfig(paths.root, { env: this.env }).catch(() =>
      defaultUserConfig(),
    )
    const pidState = await readRunnerPidState(paths.root)
    const runtimeState = await readRunnerRuntimeState(paths.root)
    const running = Boolean(pidState && isProcessAlive(pidState.pid))
    const mux = createMuxAdapter(pidState?.muxBackend ?? userConfig.runner.mux)
    const attachCommand = mux.attachCommand(pidState?.muxSession ?? userConfig.runner.session)
    return { running, pidState, runtimeState, userConfig, attachCommand }
  }

  /** Attach interactively to the local `difflab-flows` session (optionally focusing a specific job window). */
  async attachLocal(
    options: {
      readonly jobOrWindow?: string
      readonly muxBackend?: MuxBackend
      readonly session?: string
    } = {},
  ): Promise<{ readonly command: string; readonly exitCode: number }> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const userConfig = await readUserConfig(paths.root, { env: this.env }).catch(() =>
      defaultUserConfig(),
    )
    const backend = options.muxBackend ?? userConfig.runner.mux
    const session = options.session ?? userConfig.runner.session
    const mux = createMuxAdapter(backend)
    const command = mux.attachCommand(session, options.jobOrWindow)
    const exitCode = await new Promise<number>((resolveExit, reject) => {
      const child = spawn('bash', ['-lc', command], { stdio: 'inherit', env: this.env })
      child.on('error', reject)
      child.on('exit', (code) => resolveExit(code ?? 0))
    })
    return { command, exitCode }
  }

  /** Read structured logs for a local daemon job (`$DIFFLAB_HOME/runners/jobs/<jobId>/output.log`). */
  async readJobLogs(jobId: string): Promise<string> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const logPath = join(paths.root, 'runners', 'jobs', jobId, 'output.log')
    return await readFile(logPath, 'utf8')
  }

  /** Close finished `ok:` / `fail:` mux tabs and optionally remove their Git worktrees. */
  async clean(
    options: {
      readonly removeWorktrees?: boolean
      readonly muxBackend?: MuxBackend
      readonly session?: string
    } = {},
  ): Promise<{
    readonly closedWindows: string[]
  }> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const pidState = await readRunnerPidState(paths.root)
    const userConfig = await readUserConfig(paths.root, { env: this.env }).catch(() =>
      defaultUserConfig(),
    )
    return await cleanFinishedRunnerWindows({
      muxBackend: options.muxBackend ?? pidState?.muxBackend ?? userConfig.runner.mux,
      session: options.session ?? pidState?.muxSession ?? userConfig.runner.session,
      homeRoot: paths.root,
      removeWorktrees: options.removeWorktrees,
    })
  }

  /** Read or update `$DIFFLAB_HOME/config.yaml` runner and harness preferences. */
  async updateConfig(updates: SandboxConfigUpdateInput): Promise<{
    readonly path: string
    readonly config: UserConfig
  }> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const current = await readUserConfig(paths.root, { env: this.env }).catch(() =>
      defaultUserConfig(),
    )
    const nextHarnesses = { ...current.harnesses }
    if (updates.agent) {
      nextHarnesses.default = updates.agent
    }
    if (updates.postRun) {
      const targetHarness =
        updates.agent && updates.agent !== 'auto'
          ? updates.agent
          : current.harnesses.default !== 'auto'
            ? current.harnesses.default
            : 'agy'
      nextHarnesses[targetHarness] = {
        ...resolveHarnessEntryConfig(targetHarness, current.harnesses),
        postRun: updates.postRun,
      }
    }
    const next: UserConfig = {
      ...current,
      runner: {
        ...current.runner,
        ...(updates.environment ? { environment: updates.environment } : {}),
        ...(updates.maxConcurrency !== undefined ? { maxConcurrency: updates.maxConcurrency } : {}),
        ...(updates.mux ? { mux: updates.mux } : {}),
        ...(updates.session ? { session: updates.session } : {}),
        ...(updates.projectsDir ? { projectsDir: updates.projectsDir } : {}),
        ...(updates.agent ? { agent: updates.agent } : {}),
      },
      harnesses: nextHarnesses,
    }
    const saved = await writeUserConfig(paths.root, next)
    return { path: userConfigPath(paths.root), config: saved }
  }

  /** Execute a coding harness through `HarnessOrchestrator` (backing `difflab sandbox run-harness`). */
  async runHarness(
    options: Omit<HarnessOrchestratorRunOptions, 'harnessesConfig' | 'env'>,
  ): Promise<HarnessOrchestratorRunResult> {
    const paths = resolveDifflabPaths(this.home, this.env)
    const userConfig = await readUserConfig(paths.root, { env: this.env }).catch(() =>
      defaultUserConfig(),
    )
    const workspaceArg = this.env.DIFFLAB_WORKSPACE_KEY?.trim()
      ? ` --workspace ${shellQuote(this.env.DIFFLAB_WORKSPACE_KEY.trim())}`
      : ''
    const defaultSyncCommand =
      process.argv[1]?.endsWith('.ts') || process.argv[1]?.endsWith('.js')
        ? `${shellQuote(process.execPath)} ${shellQuote(process.argv[1])} sync${workspaceArg}`
        : `difflab sync${workspaceArg}`
    return await HarnessOrchestrator.create().run({
      ...options,
      syncCommand: options.syncCommand ?? defaultSyncCommand,
      harnessesConfig: userConfig.harnesses,
      env: this.env,
    })
  }

  /** Queue a flow via `POST /api/sandboxes/dispatch` (`difflab flow go <flow> --dispatch`). */
  async dispatchToQueue(options: DispatchFlowQueueOptions): Promise<DispatchFlowQueueResult> {
    const apiUrl = await this.resolveDaemonApiUrl(options.apiUrl)
    const token = options.token ?? this.config?.remote?.token ?? this.env.DIFFLAB_API_TOKEN?.trim()
    const orgSlug =
      options.orgSlug ?? this.config?.remote?.organizationId ?? this.env.DIFFLAB_ORG?.trim()

    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    if (orgSlug) headers['x-difflab-org'] = orgSlug
    if (this.env.DIFFLAB_USER_ID?.trim()) {
      headers['x-difflab-user'] = this.env.DIFFLAB_USER_ID.trim()
    }
    const bypassHeader = this.env.DIFFLAB_E2E_BYPASS_HEADER?.trim()
    const bypassValue = this.env.DIFFLAB_E2E_BYPASS_VALUE?.trim()
    if (bypassHeader && bypassValue) {
      headers[bypassHeader] = bypassValue
    }

    const res = await this.fetchImpl(`${apiUrl.replace(/\/+$/, '')}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...(orgSlug ? { orgSlug } : {}),
        workspaceKey: options.workspaceKey,
        flowName: options.flowName,
        ...(options.prompt ? { prompt: options.prompt } : {}),
        ...(options.command ? { command: options.command } : {}),
        ...(options.repoUrl ? { repoUrl: options.repoUrl } : {}),
        ...(options.branchName ? { branchName: options.branchName } : {}),
        ...(options.targetUserId ? { targetUserId: options.targetUserId } : {}),
        ...(options.parentFlowRunId ? { externalRef: `flow:${options.parentFlowRunId}` } : {}),
        executionTarget: options.executionTarget ?? 'auto',
        ...(options.muxBackend ? { muxBackend: options.muxBackend } : {}),
      }),
    })
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`Dispatch failed (HTTP ${res.status}): ${text}`)
    }
    return (await res.json()) as DispatchFlowQueueResult
  }

  /** Run a Difflab flow locally in a `host` worktree via `herdr` or `tmux`. */
  async dispatchFlow(options: DispatchFlowToSandboxOptions): Promise<DispatchFlowToSandboxResult> {
    const home = options.home ?? this.home
    const now = new Date()
    const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    const runSlug = `${yymmdd}-${normalizeMuxSession(options.flowName)}`
    const session = normalizeMuxSession(`flow-${runSlug}`)
    const flowDir = join(options.cwd, '.difflab', 'flows', runSlug)
    const flowFile = join(flowDir, 'FLOW.md')
    const logsFile = join(flowDir, 'logs.jsonl')
    await mkdir(flowDir, { recursive: true })

    const localSession = options.muxBackend === 'herdr' ? LOCAL_HERDR_SANDBOX_SESSION : session
    const syncEnabled = await this.hasCloudCredentials(home)
    const localCommand = syncEnabled
      ? wrapCommandWithSyncHeartbeat(options.command, options.syncCommand ?? 'difflab sync')
      : options.command

    const executionLine = formatFlowExecutionLine({
      mode: 'local',
      muxBackend: options.muxBackend,
      session: localSession,
    })
    await writeFile(
      flowFile,
      `# Flow run: ${options.flowName}\n\n- **Status:** in progress\n${executionLine}\n`,
      'utf8',
    )
    await writeFile(
      logsFile,
      `${JSON.stringify({
        ts: now.toISOString(),
        msg: `Local (host) flow started in ${options.muxBackend} (session ${localSession})`,
        level: 'info',
        event: 'flow.started',
      })}\n`,
      'utf8',
    )

    const mux = createMuxAdapter(options.muxBackend)
    await mux.launchCommand(localSession, localCommand, options.cwd)
    return { flowDir, flowFile, executionLine, session: localSession, syncEnabled }
  }

  private async resolveDaemonApiUrl(explicit?: string): Promise<string> {
    if (explicit?.trim()) return explicit.trim()
    if (this.config?.remote?.apiUrl) return this.config.remote.apiUrl
    if (this.env.DIFFLAB_API_URL?.trim()) return this.env.DIFFLAB_API_URL.trim()
    const paths = resolveDifflabPaths(this.home, this.env)
    try {
      const raw = await readFile(join(paths.root, 'server.json'), 'utf8')
      const parsed = JSON.parse(raw) as { url?: string }
      if (parsed.url?.trim()) return parsed.url.trim()
    } catch {
      // No local server.json running.
    }
    return 'https://app.difflab.io'
  }

  private async hasCloudCredentials(home?: string): Promise<boolean> {
    if (this.config?.remote?.token || this.env.DIFFLAB_API_TOKEN?.trim()) return true
    const baseHome = home ?? this.env.DIFFLAB_HOME ?? homedir()
    for (const candidate of [
      join(baseHome, 'credentials.json'),
      join(baseHome, '.difflab', 'credentials.json'),
    ]) {
      try {
        const raw = await readFile(candidate, 'utf8')
        if (raw.trim().length > 2) return true
      } catch {
        // Missing or unreadable credential file means offline/local-only mode.
      }
    }
    return false
  }
}

/** Format the plain Markdown execution metadata line written into `FLOW.md`. */
export function formatFlowExecutionLine(input: {
  readonly mode: 'local' | 'remote'
  readonly provider?: string
  readonly instanceName?: string
  readonly muxBackend: MuxBackend
  readonly session: string
}): string {
  if (input.mode === 'remote') {
    return `- **Execution:** remote (${input.provider ?? 'kubernetes'}, instance \`${input.instanceName ?? 'remote'}\`, mux \`${input.muxBackend}\`, session \`${input.session}\`)`
  }
  return `- **Execution:** local (host, mux \`${input.muxBackend}\`, session \`${input.session}\`)`
}

/** Build the standard `/difflab-flow go <flowName>` prompt text with optional extra instructions. */
export function buildFlowPrompt(flowName: string, prompt?: string): string {
  const header = `/difflab-flow go ${flowName}`
  const trimmed = prompt?.trim()
  return trimmed ? `${header}\n\n${trimmed}` : header
}

/** Build the autonomous agent CLI command for a flow launch (`auto`, `agy`, `opencode`, `codex`, `claude`, `pi`, or `cursor`). */
export function buildFlowCommand(
  flowName: string,
  prompt?: string,
  agent: FlowAgentKind = 'auto',
): string {
  const fullPrompt = buildFlowPrompt(flowName, prompt)
  const quoted = `'${fullPrompt.replace(/'/g, "'\\''")}'`

  const commands: Record<Exclude<FlowAgentKind, 'auto'>, string> = {
    agy: `agy --dangerously-skip-permissions --print ${quoted}`,
    opencode: `opencode run ${quoted} < /dev/null`,
    codex: `codex exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check ${quoted}`,
    claude: `claude --dangerously-skip-permissions --print ${quoted}`,
    pi: `pi --print ${quoted}`,
    cursor: `cursor-agent --print --force ${quoted}`,
  }

  if (agent !== 'auto') {
    return commands[agent]
  }

  return [
    'if command -v agy >/dev/null 2>&1; then',
    `  ${commands.agy}`,
    'elif command -v claude >/dev/null 2>&1; then',
    `  ${commands.claude}`,
    'elif command -v codex >/dev/null 2>&1; then',
    `  ${commands.codex}`,
    'elif command -v opencode >/dev/null 2>&1; then',
    `  ${commands.opencode}`,
    'elif command -v pi >/dev/null 2>&1; then',
    `  ${commands.pi}`,
    'elif command -v cursor-agent >/dev/null 2>&1; then',
    `  ${commands.cursor}`,
    'else',
    '  echo "No supported coding agent CLI found on PATH (expected agy, claude, codex, opencode, pi, or cursor-agent)" >&2',
    '  exit 127',
    'fi',
  ].join('\n')
}

/** Read a multi-line prompt from stdin (interactive TTY or piped/heredoc). */
export async function readPromptFromStdin(
  stdin: NodeJS.ReadableStream = process.stdin,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<string> {
  if ('isTTY' in stdin && (stdin as NodeJS.ReadStream).isTTY) {
    stderr.write('Enter prompt (press Ctrl-D when done):\n')
  }
  const chunks: Buffer[] = []
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

/** Dispatch a Difflab flow locally in a `host` worktree. */
export async function dispatchFlowToSandbox(
  options: DispatchFlowToSandboxOptions,
): Promise<DispatchFlowToSandboxResult> {
  return await SandboxService.withOptions({ home: options.home }).dispatchFlow(options)
}

// Helpers ---------------------------------------------------------------------
function wrapCommandWithSyncHeartbeat(command: string, syncCommand: string): string {
  const script = [
    `(while true; do sleep 15; (${syncCommand}) >/dev/null 2>&1 || true; done) &`,
    'SYNC_PID=$!',
    `trap 'kill $SYNC_PID 2>/dev/null || true; (${syncCommand}) >/dev/null 2>&1 || true' EXIT`,
    command,
  ].join('\n')
  return `bash -lc '${script.replaceAll("'", "'\\''")}'`
}
