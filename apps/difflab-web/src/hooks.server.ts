import { building } from '$app/environment'
import type { Handle, ServerInit } from '@sveltejs/kit'
import { sequence } from '@sveltejs/kit/hooks'
import { authHook } from '$lib/server/hooks/auth.js'
import { loggingHook } from '$lib/server/hooks/logging.js'
import {
  beginWebShutdown,
  ensureWebStartupReady,
  getWebRuntime,
  isWebShuttingDown,
  webLogger,
} from '$lib/server/runtime.js'

// Constants -------------------------------------------------------------------
let shutdownHooksRegistered = false

// API -------------------------------------------------------------------------
export const init: ServerInit = async () => {
  if (building) return
  try {
    await ensureWebStartupReady()
    registerShutdownHooks()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    webLogger.withMetadata({ error: message }).error('difflab-web.startup.failed')
    throw error
  }
}

export const handle: Handle = sequence(loggingHook, authHook)

// Helpers ---------------------------------------------------------------------
function registerShutdownHooks(): void {
  if (shutdownHooksRegistered) return
  shutdownHooksRegistered = true

  const onSignal = (signal: NodeJS.Signals) => {
    if (isWebShuttingDown()) return
    beginWebShutdown()
    webLogger.withMetadata({ signal }).info('difflab-web.shutdown.started')
  }

  process.on('SIGTERM', () => onSignal('SIGTERM'))
  process.on('SIGINT', () => onSignal('SIGINT'))
  process.on('sveltekit:shutdown' as NodeJS.Signals, (reason: string) => {
    void getWebRuntime()
      .close()
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        webLogger
          .withMetadata({ signal: reason, error: message })
          .error('difflab-web.shutdown.close_failed')
      })
      .finally(() => {
        webLogger
          .withMetadata({ signal: reason, timed_out: false })
          .info('difflab-web.shutdown.completed')
      })
  })
}
