import { describe, expect, it } from 'bun:test'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
          const { jobId, jobDir } = extractLaunchPathsFromCommand(input.command)
          launched.push({ windowName: input.windowName, branchName: input.branchName, jobId })
          if (jobId === 'job-11111111') {
            void completeFirst.promise.then(async () => {
              await writeFile(
                join(jobDir, 'exit.json'),
                JSON.stringify({ exitCode: 0, completedAt: new Date().toISOString() }),
                'utf8',
              )
            })
          } else {
            await writeFile(
              join(jobDir, 'exit.json'),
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

  it('when no runner.repos override is set, then the daemon clones and fetches into <DIFFLAB_HOME>/checkouts/<repo> isolated from user checkouts', async () => {
    // Arrange
    const tempRoot = await mkdtemp(join(tmpdir(), 'difflab-daemon-checkouts-'))
    const bareOrigin = join(tempRoot, 'demo-repo.git')
    const userCheckout = join(tempRoot, 'user-projects', 'demo-repo')
    const difflabHome = join(tempRoot, 'difflab-home')
    try {
      await execFileAsync('git', ['init', '--bare', '-b', 'main', bareOrigin])
      await execFileAsync('git', ['clone', bareOrigin, userCheckout])
      await execFileAsync('git', ['-C', userCheckout, 'config', 'user.email', 'dev@example.com'])
      await execFileAsync('git', ['-C', userCheckout, 'config', 'user.name', 'Dev'])
      await writeFile(join(userCheckout, 'README.md'), '# Demo\n', 'utf8')
      await execFileAsync('git', ['-C', userCheckout, 'add', '.'])
      await execFileAsync('git', ['-C', userCheckout, 'commit', '-m', 'init'])
      await execFileAsync('git', ['-C', userCheckout, 'push', '-u', 'origin', 'main'])

      const launched: Array<{ repoRoot?: string; branchName?: string }> = []
      const fakeMux: MuxAdapter = {
        backend: 'herdr',
        async ensureSession() {},
        async launchCommand() {},
        async launchWindow(input: MuxLaunchWindowInput): Promise<MuxLaunchWindowResult> {
          const { jobId, jobDir } = extractLaunchPathsFromCommand(input.command)
          launched.push({ repoRoot: input.repoRoot, branchName: input.branchName })
          await writeFile(
            join(jobDir, 'exit.json'),
            JSON.stringify({ exitCode: 0, completedAt: new Date().toISOString() }),
            'utf8',
          )
          return {
            backend: 'herdr',
            session: input.session,
            windowName: input.windowName,
            targetId: `ws-${jobId}`,
            worktreeCwd: input.repoRoot ?? input.cwd,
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

      const daemon = await SandboxRunnerDaemon.create({
        apiUrl: 'http://127.0.0.1:18787',
        env: { DIFFLAB_HOME: difflabHome },
        userConfig: defaultUserConfig(),
        muxAdapter: fakeMux,
        fetchImpl,
      })

      const startAssigned = (
        daemon as unknown as {
          startAssignedJob: (job: DaemonDispatchJob, leaseToken: string) => Promise<void>
        }
      ).startAssignedJob.bind(daemon)

      // Act 1 — first job clones into <DIFFLAB_HOME>/checkouts/demo-repo
      await startAssigned(
        {
          id: 'job-clone-1',
          organizationId: 'local',
          workspaceKey: 'DEMO',
          flowName: 'autospec',
          repoUrl: bareOrigin,
          branchName: 'main',
          assignedTarget: 'local',
          command: 'echo first',
        },
        'lease-clone-1',
      )

      // User creates and pushes a new PR branch from their own separate checkout
      await execFileAsync('git', ['-C', userCheckout, 'checkout', '-b', 'feature/diff-555'])
      await writeFile(join(userCheckout, 'feature.txt'), 'hello\n', 'utf8')
      await execFileAsync('git', ['-C', userCheckout, 'add', '.'])
      await execFileAsync('git', ['-C', userCheckout, 'commit', '-m', 'add feature'])
      await execFileAsync('git', ['-C', userCheckout, 'push', '-u', 'origin', 'feature/diff-555'])

      // Wait for job-clone-1 to finalize before dispatching second job
      const wait1 = Date.now() + 3_000
      while (Date.now() < wait1) {
        await new Promise((r) => setTimeout(r, 50))
        const active = (daemon as unknown as { activeJobs: Map<string, unknown> }).activeJobs
        if (active.size === 0) break
      }

      // Act 2 — second job reuses <DIFFLAB_HOME>/checkouts/demo-repo and fetches origin/feature/diff-555
      await startAssigned(
        {
          id: 'job-fetch-2',
          organizationId: 'local',
          workspaceKey: 'DEMO',
          flowName: 'autoreview',
          repoUrl: bareOrigin,
          branchName: 'feature/diff-555',
          assignedTarget: 'local',
          command: 'echo review',
        },
        'lease-fetch-2',
      )
      await daemon.stop('shutdown')

      // Assert — isolated checkout under DIFFLAB_HOME/checkouts/demo-repo has origin/feature/diff-555
      const expectedCheckout = join(difflabHome, 'checkouts', 'demo-repo')
      expect(launched).toEqual([
        { repoRoot: expectedCheckout, branchName: 'main' },
        { repoRoot: expectedCheckout, branchName: 'feature/diff-555' },
      ])
      const { stdout: refOut } = await execFileAsync('git', [
        '-C',
        expectedCheckout,
        'show-ref',
        '--verify',
        'refs/remotes/origin/feature/diff-555',
      ])
      expect(refOut).toContain('refs/remotes/origin/feature/diff-555')
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('when a job carries long API and bypass tokens, then mux.launchWindow stays under 1024 bytes without inline secrets and run.sh sources mode-0600 env.sh', async () => {
    // Arrange
    const tempRoot = await mkdtemp(join(tmpdir(), 'difflab-daemon-env-'))
    const repoDir = join(tempRoot, 'repo')
    const homeDir = join(tempRoot, 'home')
    const longJwt = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'a'.repeat(180)}.${'b'.repeat(64)}`
    const bypassSecret = `e2e-bypass-secret-${'x'.repeat(64)}`
    try {
      await execFileAsync('git', ['init', '-b', 'main', repoDir])
      let capturedLaunch: MuxLaunchWindowInput | null = null

      const fakeMux: MuxAdapter = {
        backend: 'herdr',
        async ensureSession() {},
        async launchCommand() {},
        async launchWindow(input: MuxLaunchWindowInput): Promise<MuxLaunchWindowResult> {
          capturedLaunch = input
          const { jobId, runScriptPath } = extractLaunchPathsFromCommand(input.command)
          // Execute the generated run.sh under bash to verify env.sh loads cleanly
          await execFileAsync('bash', [runScriptPath], { cwd: repoDir })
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
        apiUrl: 'https://preview-diff-372.difflab.io',
        home: homeDir,
        token: longJwt,
        orgSlug: 'sid',
        env: {
          DIFFLAB_E2E_BYPASS_HEADER: 'X-Difflab-E2E-Bypass',
          DIFFLAB_E2E_BYPASS_VALUE: bypassSecret,
        },
        transport: 'http',
        userConfig,
        muxAdapter: fakeMux,
        fetchImpl,
      })

      const startAssigned = (
        daemon as unknown as {
          startAssignedJob: (job: DaemonDispatchJob, leaseToken: string) => Promise<void>
        }
      ).startAssignedJob.bind(daemon)

      // Act
      await startAssigned(
        {
          id: 'job-secrets-1',
          organizationId: 'org-sid',
          workspaceKey: 'E2E',
          flowName: 'autospec',
          branchName: 'feature/env-isolation',
          assignedTarget: 'local',
          command: 'printf "%s|%s" "$DIFFLAB_API_TOKEN" "$DIFFLAB_E2E_BYPASS_VALUE"',
        },
        'lease-secrets-1',
      )
      await daemon.stop('shutdown')

      // Assert — launchWindow receives no inline env exports or secrets and stays well under macOS MAX_CANON (1024 bytes)
      expect(capturedLaunch).not.toBeNull()
      const launch = capturedLaunch!
      expect(launch.env).toBeUndefined()
      expect(launch.command.length).toBeLessThan(1024)
      expect(launch.command).not.toContain('DIFFLAB_API_TOKEN')
      expect(launch.command).not.toContain(longJwt)
      expect(launch.command).not.toContain('DIFFLAB_E2E_BYPASS_VALUE')
      expect(launch.command).not.toContain(bypassSecret)

      const { jobDir, runScriptPath: runFile } = extractLaunchPathsFromCommand(launch.command)
      const envFile = join(jobDir, 'env.sh')
      const [envStat, runStat, envContent, runContent, outputLog] = await Promise.all([
        stat(envFile),
        stat(runFile),
        readFile(envFile, 'utf8'),
        readFile(runFile, 'utf8'),
        readFile(join(jobDir, 'output.log'), 'utf8'),
      ])
      expect(envStat.mode & 0o777).toBe(0o600)
      expect(runStat.mode & 0o777).toBe(0o700)
      expect(envContent).toContain(`export DIFFLAB_API_TOKEN='${longJwt}'`)
      expect(envContent).toContain(`export DIFFLAB_E2E_BYPASS_VALUE='${bypassSecret}'`)
      expect(runContent).toContain('set +x')
      expect(runContent).toContain(`source '${envFile}'`)
      expect(outputLog).toBe(`${longJwt}|${bypassSecret}`)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })
})

// Helpers ---------------------------------------------------------------------
function extractLaunchPathsFromCommand(command: string): {
  jobId: string
  jobDir: string
  runScriptPath: string
} {
  const match = /^bash '((.*\/runners\/jobs\/([^/'"]+))\/run\.sh)'$/.exec(command.trim())
  if (!match) {
    throw new Error(`Unexpected launchWindow command format: ${command}`)
  }
  return {
    runScriptPath: match[1]!,
    jobDir: match[2]!,
    jobId: match[3]!,
  }
}

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}
