import { loadDifflabConfig } from 'difflab-config'
import { createAppLogger } from 'utils/logx'
import { server } from './index.js'
import { getSandboxEventsBroker } from './lib/server/sandboxes/events.js'
import { SandboxRunnerService } from './lib/server/sandboxes/runner-service.js'
import { WebhookService } from './lib/server/webhooks/service.js'

// Constants -------------------------------------------------------------------
const logger = createAppLogger(['difflab', 'web', 'server'])
void server

// API -------------------------------------------------------------------------
/** Attach background lease/spill sweeper and ADR 0010 retention cleanup onto `@sveltejs/adapter-node`. */
const config = loadDifflabConfig()
const runnerService = new SandboxRunnerService()
const webhookService = new WebhookService({ runnerService })

let sweepTimer: ReturnType<typeof setInterval> | null = null
let initialRetentionTimer: ReturnType<typeof setTimeout> | null = null
let retentionSweepTimer: ReturnType<typeof setInterval> | null = null

if (config.mode !== 'local') {
  sweepTimer = setInterval(() => {
    if (globalThis.__difflabWebShuttingDown) return
    void runnerService.sweepBackgroundOnce().catch((error) => {
      logger
        .withMetadata({ error: error instanceof Error ? error.message : String(error) })
        .warn('difflab-web.sandbox.sweep_failed')
    })
    void webhookService.sweepOutboxOnce().catch((error) => {
      logger
        .withMetadata({ error: error instanceof Error ? error.message : String(error) })
        .warn('difflab-web.webhook_outbox.sweep_failed')
    })
  }, 15_000)
  sweepTimer.unref()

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
  if (sweepTimer) clearInterval(sweepTimer)
  if (initialRetentionTimer) clearTimeout(initialRetentionTimer)
  if (retentionSweepTimer) clearInterval(retentionSweepTimer)
  void getSandboxEventsBroker()
    .close()
    .catch(() => undefined)
}
process.on('SIGINT', cleanupBackgroundServices)
process.on('SIGTERM', cleanupBackgroundServices)
