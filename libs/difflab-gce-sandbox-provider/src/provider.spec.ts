import { describe, expect, it } from 'bun:test'
import {
  SANDBOX_PROVIDER_SIGNATURE_HEADER,
  signSandboxProviderPayload,
  type ProviderAcquireInput,
} from 'difflab-sandbox'
import { GceComputeApiError } from './errors.js'
import { createGceSandboxProviderFromEnv, gceSandboxProvider } from './provider.js'
import { createGceSandboxProviderHandler } from './server.js'

// Setup -----------------------------------------------------------------------
type RecordedGceCall = {
  method: string
  url: string
  body: Record<string, unknown> | null
}

const sampleAcquireInput: ProviderAcquireInput = {
  orgId: 'org-1',
  orgSlug: 'acme',
  workspaceKey: 'DIFFLAB',
  userId: 'user-alice',
  instanceName: 'difflab-acme-user-alice',
  mergedMiseToml: '[tools]\nbun = "1.4.2"\n',
  fnoxToml: null,
  muxBackend: 'herdr',
  muxSession: 'difflab-flows',
  runnerToken: 'runner-jwt-secret-1',
  apiUrl: 'https://app.difflab.io',
  wsUrl: 'wss://app.difflab.io/api/sandboxes/runners/ws',
}

// Tests -----------------------------------------------------------------------
describe('given gceSandboxProvider with a mocked GCE Compute Engine API', () => {
  describe('when acquiring a new sandbox with runnerToken, apiUrl, wsUrl, and mergedMiseToml', () => {
    it('then it creates the GCE VM with the configured machineType, idleShutdownMinutes, and runner metadata keys and returns ProviderAcquireResult', async () => {
      // Arrange
      const calls: RecordedGceCall[] = []
      const fetchImpl = createMockGceFetch(calls, { existingInstance: null })
      const provider = gceSandboxProvider({
        project: 'difflab-prod',
        zone: 'us-central1-a',
        machineType: 'e2-standard-4',
        idleShutdownMinutes: 45,
        accessToken: 'fake-gcp-token',
        fetchImpl,
      })

      // Act
      const result = await provider.acquire(sampleAcquireInput)

      // Assert
      expect(result.externalId).toBe('gce:difflab-prod:us-central1-a:difflab-acme-user-alice')
      expect(result.instanceName).toBe('difflab-acme-user-alice')
      expect(result.status).toBe('bootstrapping')
      expect(result.attachCommand).toBe('herdr session attach difflab-flows')

      const createCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/instances'))
      expect(createCall).toBeDefined()
      expect(createCall?.body?.machineType).toBe('zones/us-central1-a/machineTypes/e2-standard-4')
      const metadata = createCall?.body?.metadata as
        { items?: Array<{ key: string; value: string }> } | undefined
      const items = metadata?.items ?? []
      const metaMap = new Map(items.map((item) => [item.key, item.value]))
      expect(metaMap.get('difflab-runner-token')).toBe('runner-jwt-secret-1')
      expect(metaMap.get('difflab-api-url')).toBe('https://app.difflab.io')
      expect(metaMap.get('difflab-ws-url')).toBe('wss://app.difflab.io/api/sandboxes/runners/ws')
      expect(metaMap.get('difflab-mise-toml')).toContain('bun = "1.4.2"')
      expect(metaMap.get('difflab-idle-shutdown-minutes')).toBe('45')
    })
  })

  describe('when acquiring a new sandbox with an OpenBase instanceTemplate configured', () => {
    it('then it fetches the template, uses sourceInstanceTemplate, and merges template startup-script and OpenBase labels with per-acquire difflab metadata', async () => {
      // Arrange
      const calls: RecordedGceCall[] = []
      const templateSelfLink =
        'https://www.googleapis.com/compute/v1/projects/difflab-prod/global/instanceTemplates/difflab-preview-sandbox-tmpl'
      const openbaseStartupScript =
        '#!/usr/bin/env bash\n# openbase 15m idle shutdown + sandbox_bootstrap\n'
      const fetchImpl = createMockGceFetch(calls, {
        existingInstance: null,
        instanceTemplate: {
          name: 'difflab-preview-sandbox-tmpl',
          selfLink: templateSelfLink,
          properties: {
            labels: {
              'managed-by': 'openbase',
              openbase: 'vm',
              env: 'preview-feature-diff-372',
            },
            metadata: {
              items: [
                { key: 'startup-script', value: openbaseStartupScript },
                { key: 'openbase-idle-shutdown-minutes', value: '15' },
                { key: 'difflab-runner-token', value: 'placeholder-token' },
              ],
            },
          },
        },
      })
      const provider = createGceSandboxProviderFromEnv(
        {
          DIFFLAB_GCE_PROJECT: 'difflab-prod',
          DIFFLAB_GCE_ZONE: 'us-central1-a',
          VM_TEMPLATE_SELF_LINK: templateSelfLink,
          GCP_ACCESS_TOKEN: 'fake-gcp-token',
        },
        fetchImpl,
      )

      // Act
      const result = await provider.acquire(sampleAcquireInput)

      // Assert
      expect(result.externalId).toBe('gce:difflab-prod:us-central1-a:difflab-acme-user-alice')
      expect(result.status).toBe('bootstrapping')

      const templateGet = calls.find(
        (c) =>
          c.method === 'GET' && c.url.includes('/instanceTemplates/difflab-preview-sandbox-tmpl'),
      )
      expect(templateGet).toBeDefined()

      const createCall = calls.find(
        (c) => c.method === 'POST' && c.url.includes('/instances?sourceInstanceTemplate='),
      )
      expect(createCall).toBeDefined()
      expect(createCall?.url).toContain(
        `sourceInstanceTemplate=${encodeURIComponent(templateSelfLink)}`,
      )
      // Template owns disks, machineType, and networkInterfaces
      expect(createCall?.body?.disks).toBeUndefined()
      expect(createCall?.body?.machineType).toBeUndefined()
      expect(createCall?.body?.networkInterfaces).toBeUndefined()

      // OpenBase labels preserved without overwriting managed-by=openbase
      const labels = createCall?.body?.labels as Record<string, string> | undefined
      expect(labels?.['managed-by']).toBe('openbase')
      expect(labels?.openbase).toBe('vm')
      expect(labels?.env).toBe('preview-feature-diff-372')
      expect(labels?.['difflab-org']).toBe('acme')

      // Template startup-script and OpenBase metadata preserved alongside per-acquire difflab keys
      const metadata = createCall?.body?.metadata as
        { items?: Array<{ key: string; value: string }> } | undefined
      const metaMap = new Map((metadata?.items ?? []).map((item) => [item.key, item.value]))
      expect(metaMap.get('startup-script')).toBe(openbaseStartupScript)
      expect(metaMap.get('openbase-idle-shutdown-minutes')).toBe('15')
      expect(metaMap.get('difflab-runner-token')).toBe('runner-jwt-secret-1')
      expect(metaMap.get('difflab-api-url')).toBe('https://app.difflab.io')
      expect(metaMap.get('difflab-ws-url')).toBe('wss://app.difflab.io/api/sandboxes/runners/ws')
    })

    it('then restarting an existing template-created stopped VM preserves its OpenBase startup-script on setMetadata', async () => {
      // Arrange
      const calls: RecordedGceCall[] = []
      const openbaseStartupScript = '#!/usr/bin/env bash\n# openbase bootstrap\n'
      const fetchImpl = createMockGceFetch(calls, {
        existingInstance: {
          name: 'difflab-acme-user-alice',
          status: 'TERMINATED',
          metadata: {
            fingerprint: 'fp-openbase',
            items: [
              { key: 'startup-script', value: openbaseStartupScript },
              { key: 'difflab-runner-token', value: 'expired-token' },
            ],
          },
        },
      })
      const provider = gceSandboxProvider({
        project: 'difflab-prod',
        zone: 'us-central1-a',
        instanceTemplate: 'projects/difflab-prod/global/instanceTemplates/difflab-preview-sandbox',
        accessToken: 'fake-gcp-token',
        fetchImpl,
      })

      // Act
      await provider.acquire({ ...sampleAcquireInput, runnerToken: 'fresh-token-3' })

      // Assert
      const setMeta = calls.find((c) => c.url.endsWith('/setMetadata'))
      const items = (setMeta?.body?.items as Array<{ key: string; value: string }>) ?? []
      const metaMap = new Map(items.map((item) => [item.key, item.value]))
      expect(metaMap.get('startup-script')).toBe(openbaseStartupScript)
      expect(metaMap.get('difflab-runner-token')).toBe('fresh-token-3')
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/start'))).toBe(true)
    })
  })

  describe('when acquiring an existing stopped GCE VM', () => {
    it('then it updates VM metadata with the rotated runnerToken and starts the instance without recreating the disk', async () => {
      // Arrange
      const calls: RecordedGceCall[] = []
      const fetchImpl = createMockGceFetch(calls, {
        existingInstance: {
          name: 'difflab-acme-user-alice',
          status: 'TERMINATED',
          metadata: {
            fingerprint: 'fp-123',
            items: [
              { key: 'custom-user-key', value: 'keep-me' },
              { key: 'difflab-runner-token', value: 'old-token' },
            ],
          },
        },
      })
      const provider = gceSandboxProvider({
        project: 'difflab-prod',
        zone: 'us-central1-a',
        accessToken: 'fake-gcp-token',
        fetchImpl,
      })

      // Act
      const result = await provider.acquire({
        ...sampleAcquireInput,
        runnerToken: 'rotated-runner-token-2',
      })

      // Assert
      expect(result.status).toBe('bootstrapping')
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/instances'))).toBe(false)
      const setMeta = calls.find((c) => c.url.endsWith('/setMetadata'))
      expect(setMeta?.body?.fingerprint).toBe('fp-123')
      const items = (setMeta?.body?.items as Array<{ key: string; value: string }>) ?? []
      const metaMap = new Map(items.map((item) => [item.key, item.value]))
      expect(metaMap.get('custom-user-key')).toBe('keep-me')
      expect(metaMap.get('difflab-runner-token')).toBe('rotated-runner-token-2')
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/start'))).toBe(true)
    })

    it('then it awaits the async setMetadata zone operation to DONE before calling start and awaits start to DONE', async () => {
      // Arrange
      const sequence: string[] = []
      let metaWaitCount = 0
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const method = init?.method ?? 'GET'
        if (method === 'GET' && url.includes('/instances/')) {
          sequence.push('GET:instance')
          return new Response(
            JSON.stringify({
              name: 'difflab-acme-user-alice',
              status: 'TERMINATED',
              metadata: { fingerprint: 'fp-1', items: [] },
            }),
            { status: 200 },
          )
        }
        if (method === 'POST' && url.endsWith('/setMetadata')) {
          sequence.push('POST:setMetadata')
          return new Response(
            JSON.stringify({
              name: 'op-meta-1',
              status: 'RUNNING',
              operationType: 'setMetadata',
            }),
            { status: 200 },
          )
        }
        if (method === 'POST' && url.endsWith('/operations/op-meta-1/wait')) {
          metaWaitCount += 1
          sequence.push(`POST:wait:op-meta-1#${metaWaitCount}`)
          return new Response(
            JSON.stringify({
              name: 'op-meta-1',
              status: metaWaitCount >= 2 ? 'DONE' : 'RUNNING',
              operationType: 'setMetadata',
            }),
            { status: 200 },
          )
        }
        if (method === 'POST' && url.endsWith('/start')) {
          sequence.push('POST:start')
          return new Response(
            JSON.stringify({
              name: 'op-start-1',
              status: 'RUNNING',
              operationType: 'start',
            }),
            { status: 200 },
          )
        }
        if (method === 'POST' && url.endsWith('/operations/op-start-1/wait')) {
          sequence.push('POST:wait:op-start-1')
          return new Response(
            JSON.stringify({
              name: 'op-start-1',
              status: 'DONE',
              operationType: 'start',
            }),
            { status: 200 },
          )
        }
        throw new Error(`Unexpected GCE call: ${method} ${url}`)
      }) as typeof fetch

      const provider = gceSandboxProvider({
        project: 'difflab-prod',
        zone: 'us-central1-a',
        accessToken: 'fake-gcp-token',
        fetchImpl,
      })

      // Act
      const result = await provider.acquire(sampleAcquireInput)

      // Assert — setMetadata completes fully before start is issued, and start completes before returning
      expect(result.status).toBe('bootstrapping')
      expect(sequence).toEqual([
        'GET:instance',
        'POST:setMetadata',
        'POST:wait:op-meta-1#1',
        'POST:wait:op-meta-1#2',
        'POST:start',
        'POST:wait:op-start-1',
      ])
    })

    it('then it surfaces GCE zone operation errors as GceComputeApiError instead of silently succeeding', async () => {
      // Arrange
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const method = init?.method ?? 'GET'
        if (method === 'GET' && url.includes('/instances/')) {
          return new Response(
            JSON.stringify({
              name: 'difflab-acme-user-alice',
              status: 'TERMINATED',
              metadata: { fingerprint: 'fp-1', items: [] },
            }),
            { status: 200 },
          )
        }
        if (method === 'POST' && url.endsWith('/setMetadata')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        if (method === 'POST' && url.endsWith('/start')) {
          return new Response(
            JSON.stringify({ name: 'op-start-err', status: 'RUNNING', operationType: 'start' }),
            { status: 200 },
          )
        }
        if (method === 'POST' && url.endsWith('/operations/op-start-err/wait')) {
          return new Response(
            JSON.stringify({
              name: 'op-start-err',
              status: 'DONE',
              operationType: 'start',
              httpErrorStatusCode: 400,
              error: {
                errors: [
                  {
                    code: 'RESOURCE_NOT_READY_WITH_DETAILS',
                    message: 'The resource fingerprint changed during the start operation.',
                  },
                ],
              },
            }),
            { status: 200 },
          )
        }
        throw new Error(`Unexpected GCE call: ${method} ${url}`)
      }) as typeof fetch

      const provider = gceSandboxProvider({
        project: 'difflab-prod',
        zone: 'us-central1-a',
        accessToken: 'fake-gcp-token',
        fetchImpl,
      })

      // Act & Assert
      await expect(provider.acquire(sampleAcquireInput)).rejects.toThrow(GceComputeApiError)
      await expect(provider.acquire(sampleAcquireInput)).rejects.toThrow(
        'RESOURCE_NOT_READY_WITH_DETAILS',
      )
    })
  })

  describe('when checking status of a running, terminated, or missing VM', () => {
    it('then it maps GCE states to ready, stopped, or missing', async () => {
      // Arrange
      const runningProvider = gceSandboxProvider({
        project: 'p',
        zone: 'z',
        accessToken: 'tok',
        fetchImpl: createMockGceFetch([], { existingInstance: { status: 'RUNNING' } }),
      })
      const stoppedProvider = gceSandboxProvider({
        project: 'p',
        zone: 'z',
        accessToken: 'tok',
        fetchImpl: createMockGceFetch([], { existingInstance: { status: 'TERMINATED' } }),
      })
      const missingProvider = gceSandboxProvider({
        project: 'p',
        zone: 'z',
        accessToken: 'tok',
        fetchImpl: createMockGceFetch([], { existingInstance: null }),
      })

      // Act & Assert
      expect(await runningProvider.status('gce:p:z:vm-1')).toBe('ready')
      expect(await stoppedProvider.status('gce:p:z:vm-1')).toBe('stopped')
      expect(await missingProvider.status('gce:p:z:vm-1')).toBe('missing')
    })
  })

  describe('when releasing an externalId', () => {
    it('then it stops the GCE VM without deleting its persistent disk', async () => {
      // Arrange
      const calls: RecordedGceCall[] = []
      const provider = gceSandboxProvider({
        project: 'difflab-prod',
        zone: 'us-central1-a',
        accessToken: 'tok',
        fetchImpl: createMockGceFetch(calls, { existingInstance: { status: 'RUNNING' } }),
      })

      // Act
      await provider.release('gce:difflab-prod:us-central1-a:difflab-acme-user-alice')

      // Assert
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/stop'))).toBe(true)
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    })
  })
})

describe('given createGceSandboxProviderHandler mounted behind HMAC verification', () => {
  it('when POST /acquire carries an invalid x-difflab-signature, then it returns 401 without calling GCE', async () => {
    // Arrange
    const calls: RecordedGceCall[] = []
    const handler = createGceSandboxProviderHandler({
      signingSecret: 'super-secret-key',
      providerOptions: {
        project: 'difflab-prod',
        zone: 'us-central1-a',
        accessToken: 'tok',
        fetchImpl: createMockGceFetch(calls, { existingInstance: null }),
      },
    })

    // Act
    const response = await handler(
      new Request('http://localhost/acquire', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SANDBOX_PROVIDER_SIGNATURE_HEADER]: 'sha256=deadbeef',
        },
        body: JSON.stringify(sampleAcquireInput),
      }),
    )

    // Assert
    expect(response.status).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it('when POST /acquire carries a valid x-difflab-signature, then it invokes GceSandboxProvider.acquire and returns JSON', async () => {
    // Arrange
    const calls: RecordedGceCall[] = []
    const secret = 'super-secret-key'
    const handler = createGceSandboxProviderHandler({
      signingSecret: secret,
      providerOptions: {
        project: 'difflab-prod',
        zone: 'us-central1-a',
        accessToken: 'tok',
        fetchImpl: createMockGceFetch(calls, { existingInstance: null }),
      },
    })
    const rawBody = JSON.stringify(sampleAcquireInput)

    // Act
    const response = await handler(
      new Request('http://localhost/acquire', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SANDBOX_PROVIDER_SIGNATURE_HEADER]: signSandboxProviderPayload(rawBody, secret),
        },
        body: rawBody,
      }),
    )

    // Assert
    expect(response.status).toBe(200)
    const body = (await response.json()) as { externalId: string; status: string }
    expect(body.externalId).toBe('gce:difflab-prod:us-central1-a:difflab-acme-user-alice')
    expect(body.status).toBe('bootstrapping')
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/instances'))).toBe(true)
  })
})

// Helpers ---------------------------------------------------------------------
function createMockGceFetch(
  calls: RecordedGceCall[],
  state: {
    existingInstance: Record<string, unknown> | null
    instanceTemplate?: Record<string, unknown> | null
  },
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method ?? 'GET'
    const body =
      typeof init?.body === 'string' && init.body.trim().length > 0
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : null
    calls.push({ method, url, body })

    if (method === 'GET' && url.includes('/instanceTemplates/')) {
      if (!state.instanceTemplate) {
        return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 })
      }
      return new Response(JSON.stringify(state.instanceTemplate), { status: 200 })
    }

    if (method === 'GET' && url.includes('/instances/')) {
      if (!state.existingInstance) {
        return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 })
      }
      return new Response(JSON.stringify(state.existingInstance), { status: 200 })
    }

    if (method === 'POST' && /\/operations\/[^/]+\/wait$/.test(url)) {
      return new Response(JSON.stringify({ status: 'DONE', name: 'op-1' }), { status: 200 })
    }

    return new Response(JSON.stringify({ status: 'RUNNING', name: 'op-1' }), { status: 200 })
  }) as typeof fetch
}
