import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDifflabConfig } from 'difflab-config'
import { SandboxRunnerWsHub } from 'difflab-sandbox/ws-hub'
import { configureAppLogger, createAppLogger } from 'utils/logx'
import { createAuthProvider } from './lib/server/auth/index.js'
import {
  JobLeaseConflictError,
  registerGlobalRunnerWsNotifier,
  SandboxRunnerService,
} from './lib/server/sandboxes/runner-service.js'

// Constants -------------------------------------------------------------------
const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_PORT = 3000

// API -------------------------------------------------------------------------
/** Boot SvelteKit `adapter-node` HTTP handler alongside the `/api/sandboxes/runners/ws` WebSocket hub. */
export async function startDifflabWebServer(): Promise<void> {
  await configureAppLogger()
  const logger = createAppLogger(['web', 'server'])
  const config = loadDifflabConfig()
  const authProvider = createAuthProvider(config)
  const runnerService = new SandboxRunnerService()
  const wsHub = new SandboxRunnerWsHub({
    authenticateRequest: (request) => authProvider.resolveRequest(request),
    backend: runnerService,
    isLeaseConflictError: (error) => error instanceof JobLeaseConflictError,
    onRegisterNotifier: (notifier) => registerGlobalRunnerWsNotifier(notifier),
  })

  const baseDir = fileURLToPath(new URL('.', import.meta.url))
  const siblingHandler = resolve(baseDir, 'handler.js')
  const buildHandler = resolve(baseDir, '..', 'build', 'handler.js')
  const handlerPath = existsSync(siblingHandler) ? siblingHandler : buildHandler
  const { handler } = (await import(handlerPath)) as {
    handler: (
      req: import('node:http').IncomingMessage,
      res: import('node:http').ServerResponse,
    ) => void
  }

  const host = process.env.HOST?.trim() || DEFAULT_HOST
  const port = Number(process.env.PORT || DEFAULT_PORT)

  const server = createServer((req, res) => {
    handler(req, res)
  })

  server.on('upgrade', (req, socket, head) => {
    void wsHub.handleUpgrade(req, socket, head).then((handled) => {
      if (!handled) {
        socket.destroy()
      }
    })
  })

  const shutdown = () => {
    wsHub.close()
    server.close(() => {
      process.exit(0)
    })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  server.listen(port, host, () => {
    logger
      .withMetadata({ host, port, mode: config.mode })
      .info('Listening with WebSocket runner hub')
  })
}

if (import.meta.main) {
  await startDifflabWebServer()
}
