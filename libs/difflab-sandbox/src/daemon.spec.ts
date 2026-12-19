import { describe, expect, it } from 'bun:test'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { defaultUserConfig } from 'difflab-config'
import { resolveJobBranchName, SandboxRunnerDaemon, type DaemonDispatchJob } from './daemon.js'
import type { MuxAdapter, MuxLaunchWindowInput, MuxLaunchWindowResult } from './mux/adapter.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)

// Tests -----------------------------------------------------------------------
describe('given resolveJobBranchName', () => {
  it('then explicit job.branchName is preserved with refs/heads/ stripped', () => {
    expect(
      resolveJobBranchName({
        id: '11111111-aaaa-bbbb-cccc-222222222222',
        flowName: 'autoreview',
        branchName: 'refs/heads/feature/custom-pr-branch',
        externalRef: 'DIFF-999',
        prompt: 'Review PR #42',
      }),
    ).toBe('feature/custom-pr-branch')
  })

  it('then ticket keys resolve to feature/<ticket> or fix/<ticket> for bug/fix flows', () => {
    expect(
      resolveJobBranchName({
        id: '11111111-aaaa-bbbb-cccc-222222222222',
        flowName: 'autospec',
        branchName: null,
        externalRef: 'DIFF-123',
        prompt: 'Implement DIFF-123: add branch queueing',
      }),
    ).toBe('feature/diff-123')

    expect(
      resolveJobBranchName({
        id: '11111111-aaaa-bbbb-cccc-222222222222',
        flowName: 'autofix',
        branchName: null,
        externalRef: null,
        prompt: 'Fix regression reported in CLO-42',
      }),
    ).toBe('fix/clo-42')
  })

  it('then jobs without a branch or ticket fall back to feature/<flowName>-<shortId>', () => {
    expect(
      resolveJobBranchName({
        id: '76629833-14ee-4bbb-9373-19266d792cf6',
        flowName: 'autospec',
        branchName: null,
        externalRef: null,
        prompt: 'Build a purely functional Tic-Tac-Toe game using UTF-8 and SHA-256',
      }),
    ).toBe('feature/autospec-76629833')
  })
})

describe('given SandboxRunnerDaemon with multiple flows targeting the same branch', () => {
  it('when two jobs are assigned on the same (repo, branch), then the second queues until the first completes', async () => {
    // Arrange
    const tempRoot = await mkdtemp(join(tmpdir(), 'difflab-daemon-branch-q-'))
    const repoDir = join(tempRoot, 'repo')
    const homeDir = join(tempRoot, 'home')
    try {
      await execFileAsync('git', ['init', '-b', 'main', repoDir])
      const events: Array<{ event: string; data?: Record<string, unknown> }> = []
      const launched: Array<{ windowName: string; branchName?: string; jobId: string }> = []
      const completeFirst = createDeferred<void>()

      const fakeMux: MuxAdapter = {
        backend: 'herdr',
        async ensureSession() {},
        async launchCommand() {},
        async launchWindow(input: MuxLaunchWindowInput): Promise<MuxLaunchWindowResult> {
          const jobId = input.env?.DIFFLAB_JOB_ID ?? ''
          const jobHome = input.env?.DIFFLAB_HOME ?? homeDir
          launched.push({ windowName: input.windowName, branchName: input.branchName, jobId })
          if (jobId === 'job-11111111') {
            void completeFirst.promise.then(async () => {
              await writeFile(
                join(jobHome, 'runners', 'jobs', jobId, 'exit.json'),
                JSON.stringify({ exitCode: 0, completedAt: new Date().toISOString() }),
                'utf8',
              )
            })
          } else {
            await writeFile(
              join(jobHome, 'runners', 'jobs', jobId, 'exit.json'),
              JSON.stringify({ exitCode: 0, completedAt: new Date().toISOString() }),
              'utf8',
            )
          }
          return {
            backend: 'herdr',
            session: input.session,
            windowName: input.windowName,
            targetId: `ws-${jobId}`,
            worktreeCwd: repoDir,
            attachCommand: `herdr session attach ${input.session}`,
          }
        },
        async listWindows() {
          return []
        },
        async renameWindow() {},
        async closeWindow() {},
        attachCommand(session) {
          return `herdr session attach ${session}`
        },
        remoteLaunchShellCommand(_session, command) {
          return command
        },
      }

      const fetchImpl: typeof fetch = (async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch

      const userConfig = defaultUserConfig()
      userConfig.runner.repos = { E2E: repoDir }

      const daemon = await SandboxRunnerDaemon.create({
        apiUrl: 'http://127.0.0.1:18787',
        home: homeDir,
        env: {},
        maxConcurrency: 2,
        transport: 'http',
        userConfig,
        muxAdapter: fakeMux,
        fetchImpl,
        onEvent(event: string, data?: Record<string, unknown>) {
          events.push({ event, data })
        },
      })

      const job1: DaemonDispatchJob = {
        id: 'job-11111111',
        organizationId: 'local',
        workspaceKey: 'E2E',
        flowName: 'autospec',
        branchName: 'feature/diff-123',
        assignedTarget: 'local',
        command: 'echo first',
      }
      const job2: DaemonDispatchJob = {
        id: 'job-22222222',
        organizationId: 'local',
        workspaceKey: 'E2E',
        flowName: 'autoreview',
        branchName: 'feature/diff-123',
        assignedTarget: 'local',
        command: 'echo second',
      }

      // Act
      const startAssigned = (
        daemon as unknown as {
          startAssignedJob: (job: DaemonDispatchJob, leaseToken: string) => Promise<void>
        }
      ).startAssignedJob.bind(daemon)

      await startAssigned(job1, 'lease-1')
      await startAssigned(job2, 'lease-2')

      // Assert — job2 is queued on feature/diff-123 and has NOT launched while job1 runs
      expect(launched).toHaveLength(1)
      expect(launched[0]).toMatchObject({
        jobId: 'job-11111111',
        branchName: 'feature/diff-123',
      })
      expect(
        events.some((e) => e.event === 'job.queued_branch' && e.data?.jobId === 'job-22222222'),
      ).toBe(true)

      // Act — finish job1 and wait for job2 to drain and complete
      completeFirst.resolve()
      const deadline = Date.now() + 5_000
      while (launched.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50))
      }
      await daemon.stop('shutdown')

      // Assert — job2 launched on the same branch strictly after job1 finished
      expect(launched).toHaveLength(2)
      expect(launched[1]).toMatchObject({
        jobId: 'job-22222222',
        branchName: 'feature/diff-123',
      })
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })
})

// Helpers ---------------------------------------------------------------------
function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}
