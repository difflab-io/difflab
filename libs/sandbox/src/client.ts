import { createClient, type Client, type Interceptor } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-node'
import { getActiveRequestId, REQUEST_ID_HEADER } from 'utils/logx'
import { ExecutionService, RunnerService, SandboxService } from './proto.js'

// Types -----------------------------------------------------------------------
/** Configuration for creating ConnectRPC `sandbox.v1` service clients. */
export type CreateSandboxClientsOptions = {
  readonly baseUrl: string
  readonly httpVersion?: '1.1' | '2'
  readonly getToken?: () => Promise<string | null> | string | null
  readonly getRequestId?: () => string | undefined
}

/** Bundle of typed ConnectRPC clients for `ExecutionService`, `SandboxService`, and `RunnerService`. */
export type SandboxServiceClients = {
  readonly execution: Client<typeof ExecutionService>
  readonly sandbox: Client<typeof SandboxService>
  readonly runner: Client<typeof RunnerService>
}

// API -------------------------------------------------------------------------
/** Create ConnectRPC clients for `sandbox.v1` with automatic `Authorization` and `x-request-id` propagation. */
export function createSandboxClients(options: CreateSandboxClientsOptions): SandboxServiceClients {
  const authAndCorrelation: Interceptor = (next) => async (req) => {
    const token = options.getToken ? await options.getToken() : null
    if (token && !req.header.get('authorization')) {
      req.header.set('authorization', `Bearer ${token}`)
    }
    const requestId = options.getRequestId?.() ?? getActiveRequestId()
    if (requestId && !req.header.get(REQUEST_ID_HEADER)) {
      req.header.set(REQUEST_ID_HEADER, requestId)
    }
    return await next(req)
  }

  const transport = createConnectTransport({
    baseUrl: options.baseUrl.replace(/\/+$/, ''),
    httpVersion: options.httpVersion ?? '1.1',
    interceptors: [authAndCorrelation],
  })

  return {
    execution: createClient(ExecutionService, transport),
    sandbox: createClient(SandboxService, transport),
    runner: createClient(RunnerService, transport),
  }
}
