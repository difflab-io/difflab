import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { assertIsolatedTestHome } from 'utils/testx'

// Constants -------------------------------------------------------------------
const CURRENT_DIR = dirname(fileURLToPath(import.meta.url))
export const E2E_ROOT = resolve(CURRENT_DIR, '..')
export const REPO_ROOT = resolve(E2E_ROOT, '..')
export const OUTPUTS_ROOT = join(E2E_ROOT, 'outputs')
export const WEB_ENTRYPOINT = join(REPO_ROOT, 'apps', 'difflab-web', 'build', 'index.js')
export const DB_PACKAGE_DIR = join(REPO_ROOT, 'libs', 'difflab-db')
export const CLI_ENTRYPOINT = join(REPO_ROOT, 'apps', 'difflab-cli', 'src', 'index.ts')
export const CLI_DIST_ENTRYPOINT = join(REPO_ROOT, 'apps', 'difflab-cli', 'dist', 'index.js')

// Types -----------------------------------------------------------------------
export type E2ESuite = 'web' | 'cli'

export type RunningApiServer = {
  pid: number
  port: number
  serverUrl: string
  apiUrl: string
  stop: () => Promise<void>
}

export type FailedApiStartup = {
  exitCode: number | null
  signal: NodeJS.Signals | null
  log: string
}

export type StartApiOptions = {
  mode?: 'local' | 'cloud'
  port?: number
  stateDir?: string
  env?: Record<string, string | undefined>
  startupTimeoutMs?: number
}

export type RunCliOptions = {
  cwd?: string
  env?: Record<string, string | undefined>
  timeoutMs?: number
}

export type CliResult = {
  exitCode: number
  stdout: string
  stderr: string
}

export type RunningPostgres = {
  connectionString: string
  stop: () => Promise<void>
}

export type E2ETestContext = {
  suite: E2ESuite
  spec: string
  slug: string
  rootDir: string
  difflabHome: string
  workspaceDir: string
  cliLogPath: string
  cliPrettyLogPath: string
  apiLogPath: string
  apiPrettyLogPath: string
  appendCliLog: (text: string) => Promise<void>
  appendApiLog: (text: string) => Promise<void>
  readApiLog: () => Promise<string>
  readCliLog: () => Promise<string>
  startPostgres: () => Promise<RunningPostgres>
  runApiMigrate: (env?: Record<string, string | undefined>) => Promise<CliResult>
  startApiServer: (options?: StartApiOptions) => Promise<RunningApiServer>
  startApiExpectingFailure: (options?: StartApiOptions) => Promise<FailedApiStartup>
  runCli: (args: string[], options?: RunCliOptions) => Promise<CliResult>
  cleanup: () => Promise<void>
}

// API -------------------------------------------------------------------------
export async function createE2EContext(
  suite: E2ESuite,
  spec: string,
  testLabel: string,
): Promise<E2ETestContext> {
  const slug = slugify(testLabel)
  const rootDir = join(OUTPUTS_ROOT, suite, spec, slug)
  const difflabHome = join(rootDir, 'difflab-home')
  const workspaceDir = join(rootDir, 'workspace')
  const cliLogPath = join(rootDir, 'cli.log')
  const cliPrettyLogPath = join(rootDir, 'cli.pretty.log')
  const apiLogPath = join(rootDir, 'api.log')
  const apiPrettyLogPath = join(rootDir, 'api.pretty.log')

  assertIsolatedTestHome(difflabHome)

  await rm(rootDir, { recursive: true, force: true })
  await mkdir(difflabHome, { recursive: true })
  await mkdir(workspaceDir, { recursive: true })
  await writeFile(cliLogPath, '', 'utf8')
  await writeFile(cliPrettyLogPath, '', 'utf8')
  await writeFile(apiLogPath, '', 'utf8')
  await writeFile(apiPrettyLogPath, '', 'utf8')

  const cleanupCallbacks: Array<() => Promise<void>> = []

  const appendCliLog = async (text: string): Promise<void> => {
    await appendFile(cliLogPath, text, 'utf8')
    await appendFile(cliPrettyLogPath, formatPrettyLogChunk(text), 'utf8')
  }

  const appendApiLog = async (text: string): Promise<void> => {
    await appendFile(apiLogPath, text, 'utf8')
    await appendFile(apiPrettyLogPath, formatPrettyLogChunk(text), 'utf8')
  }

  const readApiLog = async (): Promise<string> => {
    return await readFile(apiLogPath, 'utf8')
  }

  const readCliLog = async (): Promise<string> => {
    return await readFile(cliLogPath, 'utf8')
  }

  const startPostgres = async (): Promise<RunningPostgres> => {
    const db = new PGlite()
    await db.waitReady
    const server = new PGLiteSocketServer({
      db,
      host: '127.0.0.1',
      port: 0,
      maxConnections: 15,
    })
    await server.start()
    const connectionString = `postgres://postgres@${server.getServerConn()}/postgres`
    await appendApiLog(
      `${JSON.stringify({ event: 'e2e.postgres.started', connection_string: connectionString })}\n`,
    )

    let stopped = false
    const stop = async () => {
      if (stopped) return
      stopped = true
      await server.stop()
      await db.close()
    }
    cleanupCallbacks.push(stop)

    return { connectionString, stop }
  }

  const runApiMigrate = async (
    envOverrides: Record<string, string | undefined> = {},
  ): Promise<CliResult> => {
    const env = buildCleanEnv({
      DIFFLAB_HOME: difflabHome,
      DIFFLAB_LOG: 'debug',
      ...envOverrides,
    })
    const result = await runSubprocess(
      process.execPath,
      ['run', '--cwd', DB_PACKAGE_DIR, 'migrate'],
      {
        cwd: REPO_ROOT,
        env,
        timeoutMs: 20_000,
      },
    )
    await appendApiLog(formatProcessTranscript('difflab-db migrate', [], result))
    return result
  }

  const startApiServer = async (options: StartApiOptions = {}): Promise<RunningApiServer> => {
    const port = options.port && options.port > 0 ? options.port : await reserveFreePort()
    const stateDir = options.stateDir ?? difflabHome
    const mode = options.mode ?? 'local'
    const serverUrl = `http://127.0.0.1:${port}`
    const env = buildCleanEnv({
      HOST: '127.0.0.1',
      PORT: String(port),
      ORIGIN: serverUrl,
      DIFFLAB_HOME: stateDir,
      DIFFLAB_MODE: mode,
      DIFFLAB_AUTH_PROVIDER: mode === 'local' ? 'local' : 'token',
      DIFFLAB_LOG: 'debug',
      ...options.env,
    })

    const child = spawn(process.execPath, [WEB_ENTRYPOINT], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let combined = ''
    let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null

    const onChunk = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      combined += text
      void appendApiLog(text)
    }

    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal }
    })

    let stopped = false
    const stop = async (): Promise<void> => {
      if (stopped) return
      stopped = true
      await terminateChild(child)
    }
    cleanupCallbacks.push(stop)

    const deadline = Date.now() + (options.startupTimeoutMs ?? 15_000)
    while (Date.now() < deadline) {
      const currentExit = exitInfo as { code: number | null; signal: NodeJS.Signals | null } | null
      if (currentExit) {
        throw new Error(
          `difflab-web exited before ready (code=${currentExit.code}, signal=${currentExit.signal}):\n${combined}`,
        )
      }
      if (await checkHealth(serverUrl)) {
        return {
          pid: child.pid ?? 0,
          port,
          serverUrl,
          apiUrl: serverUrl,
          stop,
        }
      }
      await sleep(40)
    }

    await stop()
    throw new Error(`Timed out waiting for difflab-web to become ready:\n${combined}`)
  }

  const startApiExpectingFailure = async (
    options: StartApiOptions = {},
  ): Promise<FailedApiStartup> => {
    const port = options.port ?? (await reserveFreePort())
    const stateDir = options.stateDir ?? difflabHome
    const mode = options.mode ?? 'local'
    const serverUrl = `http://127.0.0.1:${port}`
    const env = buildCleanEnv({
      HOST: '127.0.0.1',
      PORT: String(port),
      ORIGIN: serverUrl,
      DIFFLAB_HOME: stateDir,
      DIFFLAB_MODE: mode,
      DIFFLAB_AUTH_PROVIDER: mode === 'local' ? 'local' : 'token',
      DIFFLAB_LOG: 'debug',
      ...options.env,
    })

    const child = spawn(process.execPath, [WEB_ENTRYPOINT], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let combined = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      combined += text
      void appendApiLog(text)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      combined += text
      void appendApiLog(text)
    })

    const exitResult = await new Promise<{
      exitCode: number | null
      signal: NodeJS.Signals | null
    }>((resolveExit, rejectExit) => {
      const timer = setTimeout(() => {
        void terminateChild(child)
        rejectExit(
          new Error(`Expected difflab-web startup failure, but process stayed alive:\n${combined}`),
        )
      }, options.startupTimeoutMs ?? 10_000)

      child.on('exit', (code, signal) => {
        clearTimeout(timer)
        resolveExit({ exitCode: code, signal })
      })
    })

    await sleep(25)
    return {
      exitCode: exitResult.exitCode,
      signal: exitResult.signal,
      log: await readApiLog(),
    }
  }

  const runCli = async (args: string[], options: RunCliOptions = {}): Promise<CliResult> => {
    const cwd = options.cwd ?? workspaceDir
    const env = buildCleanEnv({
      DIFFLAB_HOME: difflabHome,
      DIFFLAB_MODE: 'local',
      DIFFLAB_LOG: 'debug',
      ...options.env,
    })
    const result = await runSubprocess(process.execPath, [CLI_ENTRYPOINT, ...args], {
      cwd,
      env,
      timeoutMs: options.timeoutMs ?? 20_000,
    })
    await appendCliLog(formatProcessTranscript('difflab', args, result, cwd))
    return result
  }

  const cleanup = async (): Promise<void> => {
    for (const callback of cleanupCallbacks.reverse()) {
      try {
        await callback()
      } catch {
        // Best-effort cleanup while retaining output artifacts.
      }
    }
  }

  return {
    suite,
    spec,
    slug,
    rootDir,
    difflabHome,
    workspaceDir,
    cliLogPath,
    cliPrettyLogPath,
    apiLogPath,
    apiPrettyLogPath,
    appendCliLog,
    appendApiLog,
    readApiLog,
    readCliLog,
    startPostgres,
    runApiMigrate,
    startApiServer,
    startApiExpectingFailure,
    runCli,
    cleanup,
  }
}

export async function isTcpPortListening(port: number, host = '127.0.0.1'): Promise<boolean> {
  try {
    const response = await fetch(`http://${host}:${port}/api/health`, {
      signal: AbortSignal.timeout(300),
    })
    return response.status > 0
  } catch {
    return false
  }
}

export async function reserveFreePort(host = '127.0.0.1'): Promise<number> {
  return await new Promise<number>((resolvePort, rejectPort) => {
    const server = createServer()
    server.once('error', rejectPort)
    server.listen(0, host, () => {
      const address = server.address()
      const assigned = typeof address === 'object' && address ? address.port : 0
      server.close((err) => {
        if (err) rejectPort(err)
        else resolvePort(assigned)
      })
    })
  })
}

export function buildCleanEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env }
  delete base.DIFFLAB_HOME
  delete base.DIFFLAB_MODE
  delete base.DIFFLAB_API_TOKEN
  delete base.DIFFLAB_API_URL
  delete base.DIFFLAB_WORKSPACE
  delete base.DIFFLAB_AUTH_PROVIDER
  delete base.DIFFLAB_LOG
  delete base.DIFFLAB_MIN_CLIENT_VERSION
  delete base.DIFFLAB_LATEST_CLIENT_VERSION
  delete base.OIDC_ISSUER_URL
  delete base.OIDC_CLIENT_ID
  delete base.OIDC_CLIENT_SECRET
  delete base.SESSION_SECRET
  delete base.DATABASE_URL
  delete base.HOST
  delete base.PORT
  delete base.ORIGIN
  base.GIT_CEILING_DIRECTORIES = OUTPUTS_ROOT
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete base[key]
    } else {
      base[key] = value
    }
  }
  return base
}

// Helpers ---------------------------------------------------------------------
function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96)
}

async function runSubprocess(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<CliResult> {
  return await new Promise<CliResult>((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    const timer = setTimeout(() => {
      void terminateChild(child)
      rejectRun(
        new Error(
          `Subprocess timed out after ${options.timeoutMs}ms: ${command} ${args.join(' ')}`,
        ),
      )
    }, options.timeoutMs)

    child.on('error', (err) => {
      clearTimeout(timer)
      rejectRun(err)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolveRun({
        exitCode: code ?? 1,
        stdout,
        stderr,
      })
    })
  })
}

function formatProcessTranscript(
  program: string,
  args: string[],
  result: CliResult,
  cwd?: string,
): string {
  const lines = [
    `=== ${new Date().toISOString()} ===`,
    ...(cwd ? [`cwd: ${cwd}`] : []),
    `$ ${[program, ...args].join(' ')}`,
    `exit_code: ${result.exitCode}`,
  ]
  if (result.stdout) {
    lines.push('--- stdout ---', result.stdout.trimEnd())
  }
  if (result.stderr) {
    lines.push('--- stderr ---', result.stderr.trimEnd())
  }
  lines.push('')
  return `${lines.join('\n')}\n`
}

async function terminateChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return
    await sleep(30)
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // Already exited.
  }
}

async function checkHealth(serverUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/health`, {
      signal: AbortSignal.timeout(500),
    })
    return response.ok
  } catch {
    return false
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
} as const

function formatPrettyLogChunk(chunk: string): string {
  const trailingNewline = chunk.endsWith('\n')
  const rawLines = trailingNewline ? chunk.slice(0, -1).split('\n') : chunk.split('\n')
  const formatted = rawLines.map(formatPrettyLogLine).join('\n')
  return trailingNewline ? `${formatted}\n` : formatted
}

function formatPrettyLogLine(line: string): string {
  const trimmed = line.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return formatJsonLogRecord(parsed)
      }
    } catch {
      // Fall through to plain line formatting.
    }
  }
  if (trimmed.startsWith('=== ') && trimmed.endsWith(' ===')) {
    return `${ANSI.bold}${ANSI.cyan}${line}${ANSI.reset}`
  }
  if (trimmed.startsWith('$ ')) {
    return `${ANSI.bold}${ANSI.blue}${line}${ANSI.reset}`
  }
  if (trimmed.startsWith('exit_code: ')) {
    const ok = trimmed === 'exit_code: 0'
    return `${ok ? ANSI.green : ANSI.red}${ANSI.bold}${line}${ANSI.reset}`
  }
  if (trimmed === '--- stdout ---' || trimmed === '--- stderr ---') {
    return `${ANSI.yellow}${ANSI.dim}${line}${ANSI.reset}`
  }
  return line
}

function formatJsonLogRecord(record: Record<string, unknown>): string {
  const timestamp = typeof record['@timestamp'] === 'string' ? record['@timestamp'] : null
  const level = typeof record.level === 'string' ? record.level.toUpperCase() : null
  const logger = typeof record.logger === 'string' ? record.logger : null
  const message =
    typeof record.message === 'string'
      ? record.message
      : typeof record.event === 'string'
        ? record.event
        : null

  const headerParts: string[] = []
  if (timestamp) {
    const shortTime = timestamp.includes('T')
      ? timestamp.split('T')[1]!.replace('Z', '')
      : timestamp
    headerParts.push(`${ANSI.gray}${shortTime}${ANSI.reset}`)
  }
  if (level) {
    headerParts.push(colorizeLevel(level))
  }
  if (logger) {
    headerParts.push(`${ANSI.magenta}${logger}${ANSI.reset}`)
  }
  if (message) {
    headerParts.push(`${ANSI.bold}${message}${ANSI.reset}`)
  }

  const extraEntries = Object.entries(record).filter(
    ([key]) =>
      key !== '@timestamp' &&
      key !== 'level' &&
      key !== 'logger' &&
      key !== 'message' &&
      (record.message !== undefined || key !== 'event'),
  )
  if (extraEntries.length === 0) {
    return headerParts.length > 0 ? headerParts.join(' ') : JSON.stringify(record)
  }

  const fields = extraEntries
    .map(
      ([key, value]) =>
        `  ${ANSI.cyan}${key}${ANSI.reset}${ANSI.dim}=${ANSI.reset}${colorizeValue(value)}`,
    )
    .join('\n')
  return headerParts.length > 0 ? `${headerParts.join(' ')}\n${fields}` : fields
}

function colorizeLevel(level: string): string {
  switch (level) {
    case 'TRACE':
      return `${ANSI.gray}[TRC]${ANSI.reset}`
    case 'DEBUG':
      return `${ANSI.cyan}[DBG]${ANSI.reset}`
    case 'INFO':
      return `${ANSI.green}[INF]${ANSI.reset}`
    case 'WARN':
    case 'WARNING':
      return `${ANSI.yellow}[WRN]${ANSI.reset}`
    case 'ERROR':
    case 'FATAL':
      return `${ANSI.bold}${ANSI.red}[${level.slice(0, 3)}]${ANSI.reset}`
    default:
      return `${ANSI.gray}[${level}]${ANSI.reset}`
  }
}

function colorizeValue(value: unknown): string {
  if (value === null || value === undefined) return `${ANSI.gray}${String(value)}${ANSI.reset}`
  if (typeof value === 'boolean') return `${ANSI.yellow}${String(value)}${ANSI.reset}`
  if (typeof value === 'number') return `${ANSI.green}${String(value)}${ANSI.reset}`
  if (typeof value === 'string') return value
  return `${ANSI.dim}${JSON.stringify(value)}${ANSI.reset}`
}
