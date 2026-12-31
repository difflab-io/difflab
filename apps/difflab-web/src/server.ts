import { loadDifflabConfig } from 'difflab-config'
import { SandboxRunnerWsHub } from 'difflab-sandbox/ws-hub'
import { server } from './index.js'
import { createAuthProvider } from './lib/server/auth/index.js'
import {
  JobLeaseConflictError,
  registerGlobalRunnerWsNotifier,
  SandboxRunnerService,
} from './lib/server/sandboxes/runner-service.js'

// API -------------------------------------------------------------------------
/** Attach the legacy `/api/sandboxes/runners/ws` WebSocket hub onto `@sveltejs/adapter-node`'s HTTP server. */
const config = loadDifflabConfig()
const authProvider = globalThis.__difflabWebRuntime?.authProvider ?? createAuthProvider(config)
const wsHub = new SandboxRunnerWsHub({
  authenticateRequest: (request) => authProvider.resolveRequest(request),
  backend: new SandboxRunnerService(),
  isLeaseConflictError: (error) => error instanceof JobLeaseConflictError,
  onRegisterNotifier: (notifier) => registerGlobalRunnerWsNotifier(notifier),
})

server.server?.on('upgrade', (req, socket, head) => {
  if (globalThis.__difflabWebShuttingDown) {
    socket.destroy()
    return
  }
  void wsHub.handleUpgrade(req, socket, head).then((handled) => {
    if (!handled) {
      socket.destroy()
    }
  })
})

const closeWsHub = () => wsHub.close()
process.on('SIGINT', closeWsHub)
process.on('SIGTERM', closeWsHub)
