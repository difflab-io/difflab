import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDifflabConfig } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { findFreePort, waitForHttpOk } from 'utils/netx'
import { openUrlInBrowser, waitForChildProcess } from 'utils/processx'

// Constants -------------------------------------------------------------------
const HEALTH_TIMEOUT_MS = 15_000
const STOP_TIMEOUT_MS = 3_000
const SERVER_STATE_FILE = 'server.json'

// Types -----------------------------------------------------------------------
/** Options for `runDifflabServerUp`. */
export type RunServerUpOptions = {
  readonly home?: string
  readonly host?: string
  readonly port?: number
  readonly open?: boolean
  readonly detach?: boolean
  readonly version: string
  readonly write: (line: string) => void
  readonly env?: NodeJS.ProcessEnv
}

/** Options for `runDifflabServerDown`. */
export type RunServerDownOptions = {
  readonly home?: string
  readonly write: (line: string) => void
  readonly env?: NodeJS.ProcessEnv
}

type ServerStateRecord = {
  pid: number
  url: string
  host: string
  port: number
  mode: string
  authProvider: string
}

// API -------------------------------------------------------------------------
/** Launch the embedded `difflab-web` server with no auth by default, honoring auth and DB env vars when set. */
export async function runDifflabServerUp(options: RunServerUpOptions): Promise<void> {
  const env = options.env ?? process.env
  const config = loadDifflabConfig({ home: options.home, env })

  if (config.mode === 'local') {
    const db = await DifflabDb.open({ mode: 'local', stateDir: config.paths.root, env })
    await db.close()
  }

  const stateFile = join(config.paths.root, SERVER_STATE_FILE)
  const existing = await readServerState(stateFile)
  if (existing && isProcessAlive(existing.pid)) {
    options.write(`Difflab server already running at ${existing.url} (pid=${existing.pid})`)
    return
  }

  const host = options.host?.trim() || env.HOST?.trim() || '127.0.0.1'
  const port = options.port && options.port > 0 ? options.port : await findFreePort(host)
  if (options.port && options.port > 0) {
    await assertPortAvailable(host, port)
  }
  const url = `http://${host}:${port}`
  const entrypoint = env.DIFFLAB_WEB_ENTRYPOINT?.trim() || resolveEmbeddedWebEntrypoint()

  const child = spawn(process.execPath, [entrypoint], {
    detached: options.detach === true,
    stdio: options.detach ? 'ignore' : ['ignore', 'pipe', 'pipe'],
    env: {
      ...env,
      DIFFLAB_MODE: config.mode,
      DIFFLAB_AUTH_PROVIDER: config.authProvider,
      DIFFLAB_HOME: config.paths.root,
      HOST: host,
      PORT: String(port),
      ORIGIN: url,
    },
  })

  if (!options.detach) {
    child.stdout?.on('data', (chunk: Buffer) => process.stderr.write(chunk))
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk))
  }

  try {
    await waitForHttpOk(`${url}/api/health`, {
      timeoutMs: HEALTH_TIMEOUT_MS,
      checkAborted: () =>
        child.exitCode !== null ? `difflab-web exited early with code ${child.exitCode}` : null,
    })
  } catch (error) {
    child.kill('SIGTERM')
    throw error
  }

  const state: ServerStateRecord = {
    pid: child.pid ?? 0,
    url,
    host,
    port,
    mode: config.mode,
    authProvider: config.authProvider,
  }
  await writeServerState(stateFile, state)

  options.write(
    `Difflab server ready at ${url} (mode=${config.mode}, auth=${config.authProvider}, pid=${state.pid})`,
  )

  if (options.open !== false) {
    openUrlInBrowser(url)
  }

  if (options.detach) {
    child.unref()
    return
  }

  try {
    await waitForChildProcess(child)
  } finally {
    await removeServerStateIfOwned(stateFile, state.pid)
  }
}

/** Stop the running local `difflab server up` process recorded in `$DIFFLAB_HOME/server.json`. */
export async function runDifflabServerDown(options: RunServerDownOptions): Promise<void> {
  const env = options.env ?? process.env
  const config = loadDifflabConfig({ home: options.home, env })
  const stateFile = join(config.paths.root, SERVER_STATE_FILE)
  const state = await readServerState(stateFile)

  if (!state || !isProcessAlive(state.pid)) {
    await rm(stateFile, { force: true })
    options.write('No running Difflab server found.')
    return
  }

  try {
    process.kill(state.pid, 'SIGTERM')
  } catch {
    await rm(stateFile, { force: true })
    options.write('No running Difflab server found.')
    return
  }

  const deadline = Date.now() + STOP_TIMEOUT_MS
  while (Date.now() < deadline && isProcessAlive(state.pid)) {
    await sleep(40)
  }

  if (isProcessAlive(state.pid)) {
    try {
      process.kill(state.pid, 'SIGKILL')
    } catch {
      // Process already exited.
    }
  }

  await rm(stateFile, { force: true })
  options.write(`Stopped Difflab server at ${state.url} (pid=${state.pid})`)
}

// Helpers ---------------------------------------------------------------------
function resolveEmbeddedWebEntrypoint(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    join(currentDir, 'web', 'server.js'),
    join(currentDir, '..', '..', 'dist', 'web', 'server.js'),
    join(currentDir, '..', '..', '..', 'difflab-web', 'build', 'server.js'),
    join(currentDir, 'web', 'index.js'),
    join(currentDir, '..', '..', 'dist', 'web', 'index.js'),
    join(currentDir, '..', '..', '..', 'difflab-web', 'build', 'index.js'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  throw new Error(
    `Embedded difflab-web build not found. Run \`mise run //apps/difflab-cli:build\` or set DIFFLAB_WEB_ENTRYPOINT.`,
  )
}

async function readServerState(stateFile: string): Promise<ServerStateRecord | null> {
  try {
    const raw = await readFile(stateFile, 'utf8')
    const parsed = JSON.parse(raw) as Partial<ServerStateRecord>
    if (typeof parsed.pid !== 'number' || !parsed.url) return null
    return parsed as ServerStateRecord
  } catch {
    return null
  }
}

async function writeServerState(stateFile: string, state: ServerStateRecord): Promise<void> {
  await mkdir(dirname(stateFile), { recursive: true })
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

async function removeServerStateIfOwned(stateFile: string, pid: number): Promise<void> {
  const current = await readServerState(stateFile)
  if (current?.pid === pid) {
    await rm(stateFile, { force: true })
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

function assertPortAvailable(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${port} on ${host} is already in use. Stop the existing server or choose a different --port.`,
          ),
        )
        return
      }
      reject(error)
    })
    probe.listen(port, host, () => {
      probe.close(() => resolve())
    })
  })
}
