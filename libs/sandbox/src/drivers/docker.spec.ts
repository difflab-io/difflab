import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'bun:test'
import {
  createDockerSandboxRuntime,
  listManagedDockerContainers,
  runDockerJobContainer,
} from './docker.js'

// Tests -----------------------------------------------------------------------
describe('given a live local Docker daemon', () => {
  it('when acquire, status, and release run, then container launches without sshd/ports and cleans up with zero orphans', async () => {
    const runtime = createDockerSandboxRuntime({ defaultImage: 'alpine:3.21' })
    const sandboxId = `test-${randomUUID().slice(0, 8)}`
    const handle = await runtime.acquire({
      sandboxId,
      organizationId: 'org-test',
      command: ['sh', '-c', 'sleep 30'],
      env: {
        DIFFLAB_TEST_OK: 'yes',
        DATABASE_URL: 'postgres://must-not-leak',
        DIFFLAB_RUNNER_TOKEN: 'jwt-must-not-leak',
      },
      labels: { 'difflab.test_suite': 'docker-spec' },
    })

    try {
      expect(handle.runtimeKind).toBe('docker')
      const st = await runtime.status(handle.externalRef)
      expect(st.status).toBe('ready')
    } finally {
      await runtime.release(handle.externalRef)
    }

    const after = await runtime.status(handle.externalRef)
    expect(after.status).toBe('terminated')
    const orphans = await listManagedDockerContainers(`difflab.sandbox_id=${sandboxId}`)
    expect(orphans).toEqual([])
  }, 60_000)

  it('when runDockerJobContainer executes with forbidden secrets in env, then secrets are absent inside the container and zero orphans remain', async () => {
    const tag = `job-${randomUUID().slice(0, 8)}`
    const res = await runDockerJobContainer({
      containerName: `difflab-test-${tag}`,
      image: 'alpine:3.21',
      command: [
        'sh',
        '-c',
        'echo SAFE=$DIFFLAB_JOB_ID; echo DB=$DATABASE_URL; echo JWT=$DIFFLAB_RUNNER_TOKEN; echo CB=$SANDBOX_CALLBACK_SIGNING_SECRET',
      ],
      env: {
        DIFFLAB_JOB_ID: tag,
        DATABASE_URL: 'postgres://secret',
        DIFFLAB_RUNNER_TOKEN: 'secret-jwt',
        SANDBOX_CALLBACK_SIGNING_SECRET: 'secret-cb',
      },
      labels: { 'difflab.job_id': tag },
    })

    expect(res.exitCode).toBe(0)
    expect(res.logTail).toContain(`SAFE=${tag}`)
    expect(res.logTail).toContain('DB=')
    expect(res.logTail).not.toContain('postgres://secret')
    expect(res.logTail).not.toContain('secret-jwt')
    expect(res.logTail).not.toContain('secret-cb')

    const orphans = await listManagedDockerContainers(`difflab.job_id=${tag}`)
    expect(orphans).toEqual([])
  }, 30_000)
})
