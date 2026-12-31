import { describe, expect, it } from 'bun:test'
import { buildK8sJobManifest, createK8sJobSandboxRuntime, type K8sBatchClient } from './k8s-job.js'

// Tests -----------------------------------------------------------------------
describe('given zero-CRD k8s-job runtime driver', () => {
  it('when building a k8s-job manifest, then it strips control-plane secrets, disables SA token mount, runs non-root 10001:10001, and omits sshd/ports', () => {
    const manifest = buildK8sJobManifest(
      {
        sandboxId: 'sb-123',
        organizationId: 'org-1',
        jobId: 'job-456',
        image: 'ghcr.io/difflab-io/runner:test',
        env: {
          DIFFLAB_JOB_ID: 'job-456',
          DATABASE_URL: 'postgres://secret',
          DATABASE_DIRECT_URL: 'postgres://direct-secret',
          DIRECT_URL: 'postgres://openbase-direct-secret',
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
    expect(podSpec.securityContext?.runAsUser).toBe(10001)
    expect(podSpec.securityContext?.runAsGroup).toBe(10001)
    expect(container.ports).toBeUndefined()
    expect(envNames).toContain('DIFFLAB_JOB_ID')
    expect(envNames).toContain('SANDBOX_BOOTSTRAP_TOKEN')
    expect(envNames).not.toContain('DATABASE_URL')
    expect(envNames).not.toContain('DATABASE_DIRECT_URL')
    expect(envNames).not.toContain('DIRECT_URL')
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
})
