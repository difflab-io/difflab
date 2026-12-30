import { loadDifflabConfig } from 'difflab-config'
import { SandboxRunnerWsHub } from 'difflab-sandbox/ws-hub'
import { createAppLogger } from 'utils/logx'
import { server } from './index.js'
import { createAuthProvider } from './lib/server/auth/index.js'
import { getSandboxEventsBroker } from './lib/server/sandbox/index.js'
import {
  JobLeaseConflictError,
  registerGlobalRunnerWsNotifier,
  SandboxRunnerService,
} from './lib/server/sandboxes/runner-service.js'
import { WebhookService } from './lib/server/webhooks/service.js'

// Constants -------------------------------------------------------------------
const logger = createAppLogger(['difflab', 'web', 'server'])

// API -------------------------------------------------------------------------
/** Attach the legacy `/api/sandboxes/runners/ws` WebSocket hub and ADR 0010 background sweepers onto `@sveltejs/adapter-node`'s HTTP server. */
const config = loadDifflabConfig()
const authProvider = globalThis.__difflabWebRuntime?.authProvider ?? createAuthProvider(config)
const runnerService = new SandboxRunnerService()
const webhookService = new WebhookService({ runnerService })
const wsHub = new SandboxRunnerWsHub({
  authenticateRequest: (request) => authProvider.resolveRequest(request),
  backend: runnerService,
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

// ADR 0010 background outbox retry sweeper (15s) and daily 30-day retention cleanup (advisory-locked, PostgreSQL mode only).
let outboxSweepTimer: ReturnType<typeof setInterval> | null = null
let initialRetentionTimer: ReturnType<typeof setTimeout> | null = null
let retentionSweepTimer: ReturnType<typeof setInterval> | null = null

if (config.mode !== 'local') {
  outboxSweepTimer = setInterval(() => {
    if (globalThis.__difflabWebShuttingDown) return
    void webhookService.sweepOutboxOnce().catch((error) => {
      logger
        .withMetadata({ error: error instanceof Error ? error.message : String(error) })
        .warn('difflab-web.webhook_outbox.sweep_failed')
    })
  }, 15_000)
  outboxSweepTimer.unref()

  const runRetentionSweep = () => {
    if (globalThis.__difflabWebShuttingDown) return
    void webhookService
      .sweepRetentionOnce()
      .then((res) => {
        if (res.acquired && res.deletedCount > 0) {
          logger
            .withMetadata({ deleted_count: res.deletedCount })
            .info('difflab-web.webhook_retention.swept')
        }
      })
      .catch((error) => {
        logger
          .withMetadata({ error: error instanceof Error ? error.message : String(error) })
          .warn('difflab-web.webhook_retention.sweep_failed')
      })
  }
  initialRetentionTimer = setTimeout(runRetentionSweep, 1_500)
  initialRetentionTimer.unref()
  retentionSweepTimer = setInterval(runRetentionSweep, 6 * 60 * 60 * 1_000)
  retentionSweepTimer.unref()
}

const cleanupBackgroundServices = () => {
  if (outboxSweepTimer) clearInterval(outboxSweepTimer)
  if (initialRetentionTimer) clearTimeout(initialRetentionTimer)
  if (retentionSweepTimer) clearInterval(retentionSweepTimer)
  wsHub.close()
  void getSandboxEventsBroker()
    .close()
    .catch(() => undefined)
}
process.on('SIGINT', cleanupBackgroundServices)
process.on('SIGTERM', cleanupBackgroundServices)
