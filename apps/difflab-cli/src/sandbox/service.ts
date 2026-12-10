import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { DifflabConfig } from 'difflab-config'
import type { MuxBackend } from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { createMuxAdapter, normalizeMuxSession } from '../mux/adapter.js'
import {
  bootstrapWorkstation,
  type BootstrapWorkstationOptions,
  type BootstrapWorkstationResult,
} from './bootstrap.js'
import { ensureLocalDockerWorkstation } from './docker.js'
import {
  acquireRemoteSandbox,
  attachToRemoteSandbox,
  buildZeroTofuSshArgs,
  type AcquireRemoteSandboxOptions,
  type RemoteSandboxHandle,
} from './ssh.js'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

/** Dedicated Herdr session name used when running Difflab flows in a local user-machine sandbox. */
export const LOCAL_HERDR_SANDBOX_SESSION = 'difflab'

// Types -----------------------------------------------------------------------
/** Supported coding agent CLIs for autonomous flow execution. */
export type FlowAgentKind = 'auto' | 'agy' | 'opencode' | 'codex' | 'claude' | 'cursor'

/** Dependencies injected into `SandboxService`. */
export type SandboxServiceOptions = {
  readonly config?: DifflabConfig
  readonly logger?: ILogLayer
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fetchImpl?: typeof fetch
}

/** Options for acquiring a remote sandbox through `SandboxService`. */
export type SandboxServiceAcquireOptions = {
  readonly orgSlug?: string
  readonly workspaceKey: string
  readonly muxBackend?: MuxBackend
  readonly flowRunId?: string
  readonly apiUrl?: string
  readonly token?: string
}

/** Options for attaching to a remote sandbox through `SandboxService`. */
export type SandboxServiceAttachOptions = SandboxServiceAcquireOptions & {
  readonly directSsh?: boolean
}

/** Options for dispatching a flow locally (`host` or `docker`) or remotely (`--remote`). */
export type DispatchFlowToSandboxOptions = {
  readonly flowName: string
  readonly command: string
  readonly cwd: string
  readonly remote: boolean
  readonly localMode: 'host' | 'docker'
  readonly muxBackend: MuxBackend
  readonly dockerImage?: string
  readonly dockerContainerName?: string
  readonly home?: string
  readonly syncCommand?: string
  readonly orgSlug?: string
  readonly workspaceKey?: string
  readonly apiUrl?: string
  readonly token?: string
  readonly remoteConfig?: Omit<AcquireRemoteSandboxOptions, 'muxBackend' | 'flowRunId' | 'home'>
}

/** Execution summary returned by `SandboxService.dispatchFlow` / `dispatchFlowToSandbox`. */
export type DispatchFlowToSandboxResult = {
  readonly flowDir: string
  readonly flowFile: string
  readonly executionLine: string
  readonly session: string
  readonly syncEnabled?: boolean
  readonly handle?: RemoteSandboxHandle
}

// API -------------------------------------------------------------------------
/** Class-based CLI sandbox service with injected config, logger, home, and auth context. */
export class SandboxService {
  private readonly config?: DifflabConfig
  private readonly logger: ILogLayer
  private readonly home?: string
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchImpl?: typeof fetch

  private constructor(options: SandboxServiceOptions) {
    this.config = options.config
    this.logger = options.logger ?? createAppLogger('difflab-cli:sandbox')
    this.home = options.home
    this.env = options.env ?? process.env
    this.fetchImpl = options.fetchImpl
  }

  /** Construct a `SandboxService` with injected CLI dependencies. */
  static withOptions(options: SandboxServiceOptions = {}): SandboxService {
    return new SandboxService(options)
  }

  /** Bootstrap the current workstation (`mise.toml`, optional `fnox.toml`, `starship` prompt). */
  async bootstrap(
    options: Omit<BootstrapWorkstationOptions, 'instanceName' | 'home'> & {
      readonly instanceName?: string
    } = {},
  ): Promise<BootstrapWorkstationResult> {
    const instanceName = options.instanceName?.trim() || hostname()
    this.logger.withMetadata({ instanceName }).info('Bootstrapping workstation')
    return await bootstrapWorkstation({
      ...options,
      instanceName,
      home: this.home,
    })
  }

  /** Acquire a remote sandbox using explicit overrides or the signed-in CLI config. */
  async acquire(options: SandboxServiceAcquireOptions) {
    const resolved = this.resolveRemoteCredentials(options)
    this.logger
      .withMetadata({ orgSlug: resolved.orgSlug, workspaceKey: resolved.workspaceKey })
      .info('Acquiring remote sandbox')
    return await acquireRemoteSandbox({
      ...resolved,
      muxBackend: options.muxBackend,
      flowRunId: options.flowRunId,
      home: this.home,
      fetchImpl: this.fetchImpl,
    })
  }

  /** Acquire and attach interactively to a remote sandbox mux session. */
  async attach(options: SandboxServiceAttachOptions): Promise<{
    readonly handle: RemoteSandboxHandle
    readonly exitCode: number
  }> {
    const acquired = await this.acquire(options)
    const exitCode = await attachToRemoteSandbox({
      handle: acquired.handle,
      keyPath: acquired.keyPath,
      certPath: acquired.certPath,
      knownHostsPath: acquired.knownHostsPath,
      directSsh: options.directSsh,
    })
    return { handle: acquired.handle, exitCode }
  }

  /** Dispatch a Difflab flow locally (`host` or persistent `docker`) or remotely (`--remote`). */
  async dispatchFlow(options: DispatchFlowToSandboxOptions): Promise<DispatchFlowToSandboxResult> {
    const home = options.home ?? this.home
    const now = new Date()
    const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    const runSlug = `${yymmdd}-${normalizeMuxSession(options.flowName)}`
    const session = normalizeMuxSession(`flow-${runSlug}`)
    const flowDir = join(options.cwd, '.difflab', 'flows', runSlug)
    const flowFile = join(flowDir, 'FLOW.md')
    const logsFile = join(flowDir, 'logs.txt')
    await mkdir(flowDir, { recursive: true })

    if (options.remote) {
      const remoteConfig =
        options.remoteConfig ??
        (options.workspaceKey
          ? this.resolveRemoteCredentials({
              apiUrl: options.apiUrl,
              token: options.token,
              orgSlug: options.orgSlug,
              workspaceKey: options.workspaceKey,
            })
          : null)
      if (!remoteConfig) {
        throw new Error(
          'Remote flow execution requires API URL, auth token, orgSlug, and workspaceKey',
        )
      }
      const acquired = await acquireRemoteSandbox({
        ...remoteConfig,
        muxBackend: options.muxBackend,
        flowRunId: runSlug,
        home,
        fetchImpl: remoteConfig.fetchImpl ?? this.fetchImpl,
      })
      const executionLine = formatFlowExecutionLine({
        mode: 'remote',
        provider: 'sandbox',
        instanceName: acquired.handle.instanceName,
        muxBackend: acquired.handle.mux.backend,
        session: acquired.handle.mux.session,
      })
      await writeFile(
        flowFile,
        `# Flow run: ${options.flowName}\n\n- **Status:** in progress\n${executionLine}\n`,
        'utf8',
      )
      await writeFile(
        logsFile,
        `[${yymmdd}] Remote flow started on ${acquired.handle.instanceName}\n`,
        'utf8',
      )

      const mux = createMuxAdapter(acquired.handle.mux.backend)
      const bootstrapStep = acquired.handle.needsBootstrap
        ? [`difflab sandbox bootstrap --instance ${JSON.stringify(acquired.handle.instanceName)}`]
        : []
      const remoteLogFile = `/tmp/${acquired.handle.mux.session}.log`
      const wsKey = remoteConfig.workspaceKey
      const bypassHeader = this.env.DIFFLAB_E2E_BYPASS_HEADER?.trim()
      const bypassValue = this.env.DIFFLAB_E2E_BYPASS_VALUE?.trim()
      const bypassExports =
        bypassHeader && bypassValue
          ? [
              `export DIFFLAB_E2E_BYPASS_HEADER=${JSON.stringify(bypassHeader)}`,
              `export DIFFLAB_E2E_BYPASS_VALUE=${JSON.stringify(bypassValue)}`,
            ]
          : []
      const wrappedRemoteCmd = [
        'export PATH="$HOME/.opencode/bin:$HOME/.local/bin:$HOME/.bun/bin:$PATH"',
        ...bypassExports,
        `REMOTE_WS_DIR="$HOME/.difflab/workspaces/${wsKey}"`,
        'REMOTE_REPO_DIR="$(find "$REMOTE_WS_DIR" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | head -n 1)"',
        'if [[ -z "$REMOTE_REPO_DIR" ]]; then REMOTE_REPO_DIR="$REMOTE_WS_DIR/remote"; fi',
        `REMOTE_FLOW_DIR="$REMOTE_REPO_DIR/flows/${runSlug}"`,
        'mkdir -p "$REMOTE_FLOW_DIR"',
        `cat <<'FLOWEOF' > "$REMOTE_FLOW_DIR/FLOW.md"\n# Flow run: ${options.flowName}\n\n- **Status:** in progress\n${executionLine}\nFLOWEOF`,
        `printf '[%s] Remote flow started on %s\\n' ${JSON.stringify(yymmdd)} ${JSON.stringify(acquired.handle.instanceName)} >> "$REMOTE_FLOW_DIR/logs.txt"`,
        `sync_vm_logs() { if [[ -s ${JSON.stringify(remoteLogFile)} ]]; then cp ${JSON.stringify(remoteLogFile)} "$REMOTE_FLOW_DIR/vm.log" 2>/dev/null || true; fi; difflab sync >/dev/null 2>&1 || true; }`,
        'sync_vm_logs',
        '(while true; do sleep 15; sync_vm_logs; done) &',
        'SYNC_PID=$!',
        `on_exit() { rc=$?; kill $SYNC_PID 2>/dev/null || true; if [[ $rc -ne 0 ]]; then sed -i.bak "s/- \\*\\*Status:\\*\\* in progress/- **Status:** failed (exit $rc)/" "$REMOTE_FLOW_DIR/FLOW.md" 2>/dev/null || true; rm -f "$REMOTE_FLOW_DIR/FLOW.md.bak"; printf '[%s] Remote flow failed (exit %s)\\n' ${JSON.stringify(yymmdd)} "$rc" >> "$REMOTE_FLOW_DIR/logs.txt"; tail -n 20 ${JSON.stringify(remoteLogFile)} >> "$REMOTE_FLOW_DIR/logs.txt" 2>/dev/null || true; fi; sync_vm_logs; }`,
        'trap on_exit EXIT',
        ...bootstrapStep,
        options.command,
      ].join('\n')
      const remoteShell = mux.remoteLaunchShellCommand(
        acquired.handle.mux.session,
        wrappedRemoteCmd,
        '$HOME',
      )
      const sshArgs = buildZeroTofuSshArgs({
        handle: acquired.handle,
        keyPath: acquired.keyPath,
        certPath: acquired.certPath,
        knownHostsPath: acquired.knownHostsPath,
        remoteCommand: remoteShell,
      })
      await execFileAsync('ssh', sshArgs)
      return {
        flowDir,
        flowFile,
        executionLine,
        session: acquired.handle.mux.session,
        handle: acquired.handle,
      }
    }

    const localSession = options.muxBackend === 'herdr' ? LOCAL_HERDR_SANDBOX_SESSION : session
    const syncEnabled = await this.hasCloudCredentials(home)
    const localCommand = syncEnabled
      ? wrapCommandWithSyncHeartbeat(options.command, options.syncCommand ?? 'difflab sync')
      : options.command

    const executionLine = formatFlowExecutionLine({
      mode: 'local',
      localMode: options.localMode,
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
      `[${yymmdd}] Local (${options.localMode}) flow started in ${options.muxBackend} (session ${localSession})\n`,
      'utf8',
    )

    if (options.localMode === 'docker') {
      const { containerName } = await ensureLocalDockerWorkstation({
        home,
        image: options.dockerImage,
        containerName: options.dockerContainerName,
      })
      await execFileAsync('docker', [
        'exec',
        '-w',
        options.cwd,
        containerName,
        'bash',
        '-lc',
        localCommand,
      ])
      return { flowDir, flowFile, executionLine, session: localSession, syncEnabled }
    }

    const mux = createMuxAdapter(options.muxBackend)
    await mux.launchCommand(localSession, localCommand, options.cwd)
    return { flowDir, flowFile, executionLine, session: localSession, syncEnabled }
  }

  private resolveRemoteCredentials(options: {
    readonly apiUrl?: string
    readonly token?: string
    readonly orgSlug?: string
    readonly workspaceKey: string
  }): Omit<AcquireRemoteSandboxOptions, 'muxBackend' | 'flowRunId' | 'home'> {
    const apiUrl =
      options.apiUrl ??
      this.config?.remote?.apiUrl ??
      this.env.DIFFLAB_API_URL ??
      'https://app.difflab.io'
    const token = options.token ?? this.config?.remote?.token ?? this.env.DIFFLAB_API_TOKEN ?? ''
    const orgSlug =
      options.orgSlug ?? this.config?.remote?.organizationId ?? this.env.DIFFLAB_ORG ?? ''
    if (!apiUrl || !token || !orgSlug || !options.workspaceKey) {
      throw new Error(
        'Remote sandbox operations require API URL, auth token, --org, and --workspace (or `difflab login`)',
      )
    }
    return { apiUrl, token, orgSlug, workspaceKey: options.workspaceKey }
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
  mode: 'local' | 'remote'
  localMode?: 'host' | 'docker'
  provider?: string
  instanceName?: string
  muxBackend: MuxBackend
  session: string
}): string {
  if (input.mode === 'remote') {
    return `- **Execution:** remote (${input.provider ?? 'sandbox'}, instance \`${input.instanceName ?? 'remote'}\`, mux \`${input.muxBackend}\`, session \`${input.session}\`)`
  }
  return `- **Execution:** local (${input.localMode ?? 'host'}, mux \`${input.muxBackend}\`, session \`${input.session}\`)`
}

/** Build the autonomous agent CLI command for a flow launch (`auto`, `agy`, `opencode`, `codex`, `claude`, or `cursor`). */
export function buildFlowCommand(
  flowName: string,
  prompt?: string,
  agent: FlowAgentKind = 'auto',
): string {
  const trimmed = prompt?.trim()
  const header = `/difflab-flow go ${flowName}`
  const fullPrompt = trimmed ? `${header}\n\n${trimmed}` : header
  const quoted = `'${fullPrompt.replace(/'/g, "'\\''")}'`

  const commands: Record<Exclude<FlowAgentKind, 'auto'>, string> = {
    agy: `agy --dangerously-skip-permissions --print ${quoted}`,
    opencode: `opencode run ${quoted} < /dev/null`,
    codex: `codex exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check ${quoted}`,
    claude: `claude --dangerously-skip-permissions --print ${quoted}`,
    cursor: `cursor-agent --print --force ${quoted}`,
  }

  if (agent !== 'auto') {
    return commands[agent]
  }

  return [
    'if command -v agy >/dev/null 2>&1; then',
    `  ${commands.agy}`,
    'elif command -v opencode >/dev/null 2>&1; then',
    `  ${commands.opencode}`,
    'elif command -v claude >/dev/null 2>&1; then',
    `  ${commands.claude}`,
    'elif command -v codex >/dev/null 2>&1; then',
    `  ${commands.codex}`,
    'elif command -v cursor-agent >/dev/null 2>&1; then',
    `  ${commands.cursor}`,
    'else',
    '  echo "No supported coding agent CLI found on PATH (expected agy, opencode, claude, codex, or cursor-agent)" >&2',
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

/** Dispatch a Difflab flow locally (`host` or persistent `docker`) or remotely (`--remote`). */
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
