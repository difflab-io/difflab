import { describe, expect, it } from 'bun:test'
import {
  buildAgentSandboxManifest,
  createAgentSandboxRuntime,
  type K8sCustomObjectsClient,
} from './agent-sandbox.js'

// Tests -----------------------------------------------------------------------
describe('given kubernetes-sigs/agent-sandbox v1beta1 runtime driver', () => {
  it('when building an agent-sandbox manifest, then it applies gVisor runtimeClassName, non-root 10001:10001, operatingMode, shutdownTime, PVC template, and strips secrets', () => {
    const manifest = buildAgentSandboxManifest(
      {
        sandboxId: 'sb-asb-1',
        organizationId: 'org-1',
        env: { DATABASE_URL: 'secret', DIRECT_URL: 'secret-direct', DIFFLAB_JOB_ID: 'j1' },
      },
      {
        namespace: 'difflab-sandboxes',
        defaultImage: 'debian:bookworm-slim',
        runtimeClass: 'gvisor',
        workspaceStorageSize: '10Gi',
        idleTtlSeconds: 120,
        nowMs: Date.parse('2026-12-31T00:00:00.000Z'),
      },
    )
    const spec = manifest.spec as {
      operatingMode: string
      service: boolean
      shutdownPolicy: string
      shutdownTime: string
      persistentVolumeClaimRetentionPolicy: { whenDeleted: string }
      podTemplate: {
        spec: {
          runtimeClassName: string
          securityContext: { runAsUser: number }
          containers: Array<{ env: Array<{ name: string }> }>
        }
      }
      volumeClaimTemplates: Array<{ metadata: { name: string } }>
    }

    expect(manifest.apiVersion).toBe('agents.x-k8s.io/v1beta1')
    expect(spec.operatingMode).toBe('Running')
    expect(spec.service).toBe(false)
    expect(spec.shutdownPolicy).toBe('Delete')
    expect(spec.shutdownTime).toBe('2026-12-31T00:02:00.000Z')
    expect(spec.persistentVolumeClaimRetentionPolicy.whenDeleted).toBe('Delete')
    expect(spec.podTemplate.spec.runtimeClassName).toBe('gvisor')
    expect(spec.podTemplate.spec.securityContext.runAsUser).toBe(10001)
    expect(spec.volumeClaimTemplates[0]?.metadata.name).toBe('workspace')
    expect(spec.podTemplate.spec.containers[0]!.env.map((e) => e.name)).toEqual(['DIFFLAB_JOB_ID'])
  })

  it('when acquiring, hibernating, and releasing an agent-sandbox CR, then CustomObjectsApi patches operatingMode and deletes cleanly', async () => {
    const patches: Array<{ body: Record<string, unknown> }> = []
    const deletes: unknown[] = []
    const mockCustom: K8sCustomObjectsClient = {
      async createNamespacedCustomObject() {
        return {}
      },
      async getNamespacedCustomObject() {
        return { spec: { operatingMode: 'Suspended' }, status: { conditions: [] } }
      },
      async patchNamespacedCustomObject(params) {
        patches.push({ body: params.body })
      },
      async deleteNamespacedCustomObject(params) {
        deletes.push(params)
      },
    }

    const runtime = createAgentSandboxRuntime({
      namespace: 'difflab-sandboxes',
      runtimeClass: 'gvisor',
      customObjectsClient: mockCustom,
    })
    expect(runtime.kind()).toBe('agent-sandbox')

    const handle = await runtime.acquire({
      sandboxId: 'sb-asb-1',
      organizationId: 'org-1',
    })
    expect(handle.runtimeClass).toBe('gvisor')

    await runtime.release(handle.externalRef, { hibernate: true })
    expect(patches).toHaveLength(1)
    expect(patches[0]?.body).toEqual({ spec: { operatingMode: 'Suspended' } })

    const hibernated = await runtime.status(handle.externalRef)
    expect(hibernated.status).toBe('hibernated')

    await runtime.release(handle.externalRef)
    expect(deletes).toHaveLength(1)
  })
})
