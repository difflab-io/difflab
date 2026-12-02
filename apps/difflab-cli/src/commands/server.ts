import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDifflabConfig } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { findFreePort, waitForHttpOk } from 'utils/netx'
import { openUrlInBrowser, waitForChildProcess } from 'utils/processx'

// Constants -------------------------------------------------------------------
const HEALTH_TIMEOUT_MS = 15_000

// Types -----------------------------------------------------------------------
/** Options for `runDifflabServerUp`. */
export type RunServerUpOptions = {
  readonly home?: string
  readonly host?: string
  readonly port?: number
  readonly open?: boolean
  readonly version: string
  readonly write: (line: string) => void
  readonly env?: NodeJS.ProcessEnv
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

  const host = options.host?.trim() || env.HOST?.trim() || '127.0.0.1'
  const port = options.port && options.port > 0 ? options.port : await findFreePort(host)
  const url = `http://${host}:${port}`
  const entrypoint = env.DIFFLAB_WEB_ENTRYPOINT?.trim() || resolveEmbeddedWebEntrypoint()

  const child = spawn(process.execPath, [entrypoint], {
    stdio: ['ignore', 'pipe', 'pipe'],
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

  child.stdout?.on('data', (chunk: Buffer) => process.stderr.write(chunk))
  child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk))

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

  options.write(`Difflab server ready at ${url} (mode=${config.mode}, auth=${config.authProvider})`)

  if (options.open !== false) {
    openUrlInBrowser(url)
  }

  await waitForChildProcess(child)
}

// Helpers ---------------------------------------------------------------------
function resolveEmbeddedWebEntrypoint(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url))
  const candidates = [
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
