import http from 'node:http'
import http2 from 'node:http2'
import net from 'node:net'
import { connectNodeAdapter } from '@connectrpc/connect-node'
import { DifflabDb } from 'difflab-db'
import {
  createDockerSandboxRuntime,
  PostgresWakeBus,
  type SandboxRuntime,
  type WakeBus,
} from 'sandbox'
import { createAgentSandboxRuntime, createK8sJobSandboxRuntime } from 'sandbox/drivers/k8s'
import {
  configureAppLogger,
  createAppLogger,
  parseLogFormat,
  parseLogLevel,
  type ILogLayer,
} from 'utils/logx'
import { SandboxCallbackDispatcher } from './callbacks.js'
import { loadSandboxApiConfig, type SandboxApiConfig } from './config.js'
import { createSandboxRpcRoutes } from './routes.js'
import { SandboxApiService } from './service.js'

// Types -----------------------------------------------------------------------
/** Handle returned by `createSandboxApiServer` for lifecycle control and tests. */
export type SandboxApiServerHandle = {
  readonly url: string
  readonly port: number
  readonly host: string
  readonly service: SandboxApiService
  readonly callbacks: SandboxCallbackDispatcher
  readonly db: DifflabDb
  readonly wakeBus: WakeBus
  close(): Promise<void>
}

/** Injectable overrides for creating a `difflab-sandbox-api` server instance. */
export type CreateSandboxApiServerOptions = {
  readonly env?: NodeJS.ProcessEnv
  readonly config?: SandboxApiConfig
  readonly db?: DifflabDb
  readonly runtime?: SandboxRuntime
  readonly wakeBus?: WakeBus
  readonly logger?: ILogLayer
  readonly autoProvisionRemoteSandboxes?: boolean
  readonly remoteSandboxCommand?: (job: import('difflab-db').ExecutionJob) => readonly string[]
  readonly callbackRetryDelaysMs?: readonly number[]
  readonly fetchImpl?: typeof fetch
}

// API -------------------------------------------------------------------------
/** Create and start an isolated `difflab-sandbox-api` ConnectRPC (`h2c` + HTTP/1.1) server with `/healthz` and `/readyz`. */
export async function createSandboxApiServer(
  options: CreateSandboxApiServerOptions = {},
): Promise<SandboxApiServerHandle> {
  const env = options.env ?? process.env
  configureAppLogger({
    category: ['difflab'],
    level: parseLogLevel(env.DIFFLAB_LOG, 'info'),
    format: parseLogFormat(env.DIFFLAB_LOG_FORMAT, 'jsonl'),
  })
  const logger = options.logger ?? createAppLogger(['difflab', 'sandbox-api', 'server'])
  const config = options.config ?? loadSandboxApiConfig(env)

  const ownsDb = !options.db
  const db =
    options.db ??
    (await DifflabDb.fromConfig({ dialect: 'postgres', connectionString: config.DATABASE_URL }))
  if (options.db) {
    await db.checkSchemaReady()
  }

  const ownsWakeBus = !options.wakeBus
  const wakeBus =
    options.wakeBus ?? (await PostgresWakeBus.open({ connectionString: config.DATABASE_URL }))
  const runtime = options.runtime ?? createRuntimeFromConfig(config)

  const callbacks = new SandboxCallbackDispatcher({
    db,
    signingSecret: config.SANDBOX_CALLBACK_SIGNING_SECRET,
    logger,
    alertWebhookUrl: config.DIFFLAB_ALERT_WEBHOOK_URL,
    retryDelaysMs: options.callbackRetryDelaysMs,
    fetchImpl: options.fetchImpl,
  })

  const service = new SandboxApiService({
    db,
    runtime,
    wakeBus,
    callbacks,
    config,
    logger,
    autoProvisionRemoteSandboxes: options.autoProvisionRemoteSandboxes,
    remoteSandboxCommand: options.remoteSandboxCommand,
  })

  let shuttingDown = false
  const connectHandler = connectNodeAdapter({
    routes: createSandboxRpcRoutes(service, config, logger),
    fallback(req, res) {
      const url = (req.url ?? '/').split('?')[0]
      if (req.method === 'GET' && url === '/healthz') {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ status: 'ok', service: 'difflab-sandbox-api' }))
        return
      }
      if (req.method === 'GET' && url === '/readyz') {
        if (shuttingDown) {
          res.statusCode = 503
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ status: 'draining' }))
          return
        }
        void db
          .checkSchemaReady()
          .then(() => {
            res.statusCode = 200
            res.setHeader('content-type', 'application/json')
            res.end(
              JSON.stringify({
                status: 'ready',
                runtime: runtime.kind(),
              }),
            )
          })
          .catch((error) => {
            res.statusCode = 503
            res.setHeader('content-type', 'application/json')
            res.end(
              JSON.stringify({
                status: 'not_ready',
                error: error instanceof Error ? error.message : String(error),
              }),
            )
          })
        return
      }
      res.statusCode = 404
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: 'Not found' }))
    },
  })

  const h2PrefacePrefix = Buffer.from('PRI * ')
  const h1Server = http.createServer((req, res) => {
    connectHandler(req, res)
  })
  const h2Server = http2.createServer((req, res) => {
    connectHandler(req, res)
  })
  const activeSockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    activeSockets.add(socket)
    socket.on('close', () => activeSockets.delete(socket))
    socket.once('data', (chunk: Buffer) => {
      socket.pause()
      socket.unshift(chunk)
      const isH2c =
        chunk.length >= h2PrefacePrefix.length &&
        chunk.subarray(0, h2PrefacePrefix.length).equals(h2PrefacePrefix)
      if (isH2c) {
        h2Server.emit('connection', socket)
      } else {
        h1Server.emit('connection', socket)
      }
      socket.resume()
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(config.PORT, config.HOST, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const addr = server.address()
  const boundPort = typeof addr === 'object' && addr ? addr.port : config.PORT
  const connectHost = config.HOST === '0.0.0.0' ? '127.0.0.1' : config.HOST
  const url = `http://${connectHost}:${boundPort}`

  const sweepTimer = setInterval(() => {
    if (shuttingDown) return
    void service.sweepBackgroundTick().catch((error) => {
      logger
        .withMetadata({ error: error instanceof Error ? error.message : String(error) })
        .warn('sandbox-api.sweep.failed')
    })
  }, config.SANDBOX_LEASE_SWEEP_MS)
  sweepTimer.unref()

  logger
    .withMetadata({
      host: config.HOST,
      port: boundPort,
      runtime: runtime.kind(),
      protocol: 'h2c+http1',
    })
    .info('difflab-sandbox-api.server.listening')

  const close = async (): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    clearInterval(sweepTimer)

    await new Promise<void>((resolveClose) => {
      const timer = setTimeout(
        () => {
          for (const sock of activeSockets) sock.destroy()
          resolveClose()
        },
        Math.min(config.DIFFLAB_SHUTDOWN_TIMEOUT_MS, 2_000),
      )
      timer.unref()
      h1Server.closeIdleConnections?.()
      for (const sock of activeSockets) sock.end()
      server.close(() => {
        clearTimeout(timer)
        resolveClose()
      })
    })
    for (const sock of activeSockets) sock.destroy()
    h1Server.close()
    h2Server.close()

    await callbacks.drain()
    if (ownsWakeBus) {
      await wakeBus.close()
    }
    if (ownsDb) {
      await db.close()
    }
  }

  return {
    url,
    port: boundPort,
    host: config.HOST,
    service,
    callbacks,
    db,
    wakeBus,
    close,
  }
}

// Helpers ---------------------------------------------------------------------
function createRuntimeFromConfig(config: SandboxApiConfig): SandboxRuntime {
  if (config.SANDBOX_RUNTIME === 'agent-sandbox') {
    return createAgentSandboxRuntime({
      namespace: config.SANDBOX_NAMESPACE,
      defaultImage: config.SANDBOX_DEFAULT_IMAGE,
      runtimeClass: config.SANDBOX_RUNTIME_CLASS,
    })
  }
  if (config.SANDBOX_RUNTIME === 'k8s-job') {
    return createK8sJobSandboxRuntime({
      namespace: config.SANDBOX_NAMESPACE,
      defaultImage: config.SANDBOX_DEFAULT_IMAGE,
      runtimeClass: config.SANDBOX_RUNTIME_CLASS,
    })
  }
  return createDockerSandboxRuntime({
    defaultImage: config.SANDBOX_DEFAULT_IMAGE,
    network: config.SANDBOX_DOCKER_NETWORK,
  })
}

if (import.meta.main) {
  const handle = await createSandboxApiServer()
  const shutdown = (signal: NodeJS.Signals) => {
    const logger = createAppLogger(['difflab', 'sandbox-api', 'server'])
    logger.withMetadata({ signal }).info('difflab-sandbox-api.shutdown.started')
    void handle
      .close()
      .then(() => {
        logger.withMetadata({ signal }).info('difflab-sandbox-api.shutdown.completed')
        process.exit(0)
      })
      .catch((error) => {
        logger
          .withMetadata({ signal, error: error instanceof Error ? error.message : String(error) })
          .error('difflab-sandbox-api.shutdown.failed')
        process.exit(1)
      })
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}
