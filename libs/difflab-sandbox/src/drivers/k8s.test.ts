import { describe, expect, it } from 'bun:test'
import {
  buildAgentSandboxManifest,
  buildK8sJobManifest,
  createAgentSandboxRuntime,
  createK8sJobSandboxRuntime,
  type K8sBatchClient,
  type K8sCustomObjectsClient,
} from './k8s.js'

// Tests -----------------------------------------------------------------------
describe('given k8s-job and agent-sandbox runtime drivers', () => {
  it('when building a zero-CRD k8s-job manifest, then it strips control-plane secrets, disables SA token mount, runs non-root, and omits sshd/ports', () => {
    const manifest = buildK8sJobManifest(
      {
        sandboxId: 'sb-123',
        organizationId: 'org-1',
        jobId: 'job-456',
        image: 'ghcr.io/difflab-io/runner:test',
        env: {
          DIFFLAB_JOB_ID: 'job-456',
          DATABASE_URL: 'postgres://secret',
          OIDC_CLIENT_SECRET: 'oidc-secret',
          SANDBOX_CALLBACK_SIGNING_SECRET: 'cb-secret',
          DIFFLAB_RUNNER_TOKEN: 'host-runner-jwt',
          SSH_AUTH_SOCK: '/tmp/ssh.sock',
          SANDBOX_BOOTSTRAP_TOKEN: 'ephemeral-remote-token',
        },
      },
      { namespace: 'difflab-sandboxes', defaultImage: 'debian:bookworm-slim' },
    )

    const podSpec = manifest.spec!.template.spec!
    const container = podSpec.containers[0]!
    const envNames = (container.env ?? []).map((e) => e.name)

    expect(manifest.kind).toBe('Job')
    expect(podSpec.automountServiceAccountToken).toBe(false)
    expect(podSpec.securityContext?.runAsNonRoot).toBe(true)
    expect(container.ports).toBeUndefined()
    expect(envNames).toContain('DIFFLAB_JOB_ID')
    expect(envNames).toContain('SANDBOX_BOOTSTRAP_TOKEN')
    expect(envNames).not.toContain('DATABASE_URL')
    expect(envNames).not.toContain('OIDC_CLIENT_SECRET')
    expect(envNames).not.toContain('SANDBOX_CALLBACK_SIGNING_SECRET')
    expect(envNames).not.toContain('DIFFLAB_RUNNER_TOKEN')
    expect(envNames).not.toContain('SSH_AUTH_SOCK')
  })

  it('when acquiring, inspecting, and releasing a k8s-job via BatchV1Api, then lifecycle transitions map accurately', async () => {
    const created: unknown[] = []
    const deleted: unknown[] = []
    const mockBatch: K8sBatchClient = {
      async createNamespacedJob(params) {
        created.push(params)
        return params.body
      },
      async readNamespacedJob() {
        return { status: { active: 1 } }
      },
      async deleteNamespacedJob(params) {
        deleted.push(params)
      },
    }

    const runtime = createK8sJobSandboxRuntime({
      namespace: 'test-ns',
      batchClient: mockBatch,
    })
    expect(runtime.kind()).toBe('k8s-job')

    const handle = await runtime.acquire({
      sandboxId: 'sb-job-1',
      organizationId: 'org-1',
      jobId: 'job-1',
    })
    expect(handle.externalRef).toBe('test-ns/difflab-job-job-1')
    expect(created).toHaveLength(1)

    const status = await runtime.status(handle.externalRef)
    expect(status.status).toBe('ready')

    await runtime.release(handle.externalRef)
    expect(deleted).toHaveLength(1)
  })

  it('when acquiring, hibernating, and releasing an agent-sandbox CR, then CustomObjectsApi applies gVisor runtimeClassName and PVC templates', async () => {
    const patches: unknown[] = []
    const deletes: unknown[] = []
    const mockCustom: K8sCustomObjectsClient = {
      async createNamespacedCustomObject() {
        return {}
      },
      async getNamespacedCustomObject() {
        return { spec: { replicas: 0 }, status: { readyReplicas: 0 } }
      },
      async patchNamespacedCustomObject(params) {
        patches.push(params)
      },
      async deleteNamespacedCustomObject(params) {
        deletes.push(params)
      },
    }

    const manifest = buildAgentSandboxManifest(
      {
        sandboxId: 'sb-asb-1',
        organizationId: 'org-1',
        env: { DATABASE_URL: 'secret', DIFFLAB_JOB_ID: 'j1' },
      },
      {
        namespace: 'difflab-sandboxes',
        defaultImage: 'debian:bookworm-slim',
        runtimeClass: 'gvisor',
        workspaceStorageSize: '10Gi',
      },
    )
    const spec = manifest.spec as {
      podTemplate: {
        spec: { runtimeClassName: string; containers: Array<{ env: Array<{ name: string }> }> }
      }
      volumeClaimTemplates: Array<{ metadata: { name: string } }>
    }
    expect(spec.podTemplate.spec.runtimeClassName).toBe('gvisor')
    expect(spec.volumeClaimTemplates[0]?.metadata.name).toBe('workspace')
    expect(spec.podTemplate.spec.containers[0]!.env.map((e) => e.name)).toEqual(['DIFFLAB_JOB_ID'])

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

    const hibernated = await runtime.status(handle.externalRef)
    expect(hibernated.status).toBe('hibernated')

    await runtime.release(handle.externalRef)
    expect(deletes).toHaveLength(1)
  })
})
