import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const DOCKER_AVAILABLE = await isDockerAvailable()

const REMOTE_TARGETS = [
  {
    name: 'self-hosted',
    url: process.env.E2E_SELF_HOSTED_URL?.trim().replace(/\/+$/, '') ?? '',
    token: process.env.E2E_SELF_HOSTED_TOKEN?.trim() ?? '',
    org: process.env.E2E_SELF_HOSTED_ORG?.trim() ?? '',
    workspace: process.env.E2E_SELF_HOSTED_WORKSPACE?.trim() ?? 'DIFFLAB',
    enabled: Boolean(
      process.env.E2E_SELF_HOSTED_URL?.trim() &&
      process.env.E2E_SELF_HOSTED_TOKEN?.trim() &&
      process.env.E2E_SELF_HOSTED_ORG?.trim(),
    ),
  },
  {
    name: 'saas',
    url: process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? '',
    token: process.env.DIFFLAB_E2E_TOKEN?.trim() ?? '',
    org: process.env.DIFFLAB_E2E_ORG?.trim() ?? '',
    workspace: process.env.DIFFLAB_E2E_WORKSPACE?.trim() ?? 'DIFFLAB',
    enabled: Boolean(
      process.env.DIFFLAB_E2E_BASE_URL?.trim() &&
      process.env.DIFFLAB_E2E_TOKEN?.trim() &&
      process.env.DIFFLAB_E2E_ORG?.trim() &&
      process.env.DIFFLAB_E2E_GCE_LIVE === '1',
    ),
  },
] as const

const describeDocker = DOCKER_AVAILABLE ? describe : describe.skip

// Tests -----------------------------------------------------------------------
describe('When a user launches a flow', () => {
  describe.each(['tmux', 'herdr'] as const)('Given local host mode with %s', (muxBackend) => {
    let ctx: E2ETestContext
    let flowFile = ''
    let flowMarkdown = ''
    let logsText = ''
    let markerPath = ''

    beforeAll(async () => {
      ctx = await createE2EContext('cli', 'flow', `local-host-${muxBackend}`)
      markerPath = join(ctx.workspaceDir, `${muxBackend}-done.txt`)

      const res = await ctx.runCli(
        [
          'flow',
          'go',
          'tic-tac-toe',
          '--local-mode',
          'host',
          '--mux',
          muxBackend,
          '--command',
          `echo "FLOW_OK_${muxBackend}" > "${markerPath}"`,
        ],
        {
          cwd: ctx.workspaceDir,
          env: { HOME: ctx.difflabHome },
        },
      )
      expect(res.exitCode).toBe(0)
      flowFile = extractFlowFilePath(res.stdout)
      flowMarkdown = await readFile(flowFile, 'utf8')
      logsText = await readFile(join(dirname(flowFile), 'logs.jsonl'), 'utf8')
    }, 30_000)

    afterAll(async () => {
      await ctx?.cleanup()
    })

    it('records local mode, mux backend, and session metadata in FLOW.md', () => {
      expect(flowMarkdown).toContain(`local (host, mux \`${muxBackend}\``)
      if (muxBackend === 'herdr') {
        expect(flowMarkdown).toContain('session `difflab-flows`')
      }
    })

    it('creates a UTC JSONL progress log entry in logs.jsonl', () => {
      const entry = JSON.parse(logsText.trim()) as { ts: string; msg: string; level?: string }
      expect(entry.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
      expect(entry.msg).toContain(`Local (host) flow started in ${muxBackend}`)
    })

    it('executes the flow command to completion', async () => {
      const content = await waitForFile(markerPath)
      expect(content).toContain(`FLOW_OK_${muxBackend}`)
    })
  })

  describe('Given local host mode with signed-in cloud credentials (herdr)', () => {
    let ctx: E2ETestContext
    let flowMarkdown = ''
    let syncMarker = ''

    beforeAll(async () => {
      ctx = await createE2EContext('cli', 'flow', 'local-host-herdr-sync')
      const binDir = join(ctx.rootDir, 'bin')
      syncMarker = join(ctx.workspaceDir, 'sync-ran.txt')
      await mkdir(binDir, { recursive: true })
      await writeFile(
        join(ctx.difflabHome, 'credentials.json'),
        JSON.stringify({ apiUrl: 'https://app.difflab.io', token: 'e2e-test-token' }),
        'utf8',
      )
      const stubDifflab = join(binDir, 'difflab')
      await writeFile(
        stubDifflab,
        `#!/usr/bin/env bash\nif [[ "\${1:-}" == "sync" ]]; then echo "SYNC_OK" > "${syncMarker}"; fi\n`,
        { mode: 0o755 },
      )

      const res = await ctx.runCli(
        [
          'flow',
          'go',
          'signed-in-local',
          '--local-mode',
          'host',
          '--mux',
          'herdr',
          '--command',
          'echo "WORK_DONE"',
        ],
        {
          cwd: ctx.workspaceDir,
          env: {
            HOME: ctx.difflabHome,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
          },
        },
      )
      expect(res.exitCode).toBe(0)
      flowMarkdown = await readFile(extractFlowFilePath(res.stdout), 'utf8')
    }, 30_000)

    afterAll(async () => {
      await ctx?.cleanup()
    })

    it('launches inside the dedicated difflab-flows session', () => {
      expect(flowMarkdown).toContain('session `difflab-flows`')
    })

    it('syncs flow artifacts when the flow exits', async () => {
      const content = await waitForFile(syncMarker)
      expect(content.trim()).toBe('SYNC_OK')
    })
  })

  describeDocker('Given local Docker workstation mode', () => {
    let ctx: E2ETestContext
    let repoDir = ''
    let flowFile = ''
    let flowMarkdown = ''
    let logsText = ''

    beforeAll(async () => {
      await removeWorkstationContainers()
      ctx = await createE2EContext('cli', 'flow', 'local-docker')
      repoDir = join(ctx.difflabHome, 'repo')
      await mkdir(repoDir, { recursive: true })

      const res = await ctx.runCli(
        [
          'flow',
          'go',
          'tic-tac-toe',
          '--local-mode',
          'docker',
          '--docker-image',
          'debian:bookworm-slim',
          '--command',
          'echo "DOCKER_FLOW_OK" > result.txt',
        ],
        {
          cwd: repoDir,
          env: { HOME: ctx.difflabHome },
        },
      )
      if (res.exitCode !== 0) {
        throw new Error(`docker flow failed: ${res.stderr || res.stdout}`)
      }
      flowFile = extractFlowFilePath(res.stdout)
      flowMarkdown = await readFile(flowFile, 'utf8')
      logsText = await readFile(join(dirname(flowFile), 'logs.jsonl'), 'utf8')
    }, 60_000)

    afterAll(async () => {
      await removeWorkstationContainers()
      await ctx?.cleanup()
    })

    it('writes FLOW.md and logs.jsonl directly to the mounted host HOME', () => {
      expect(flowMarkdown).toContain('local (docker')
      const entry = JSON.parse(logsText.trim()) as { ts: string; msg: string }
      expect(entry.msg).toContain('Local (docker) flow started')
    })

    it('executes the flow command inside the container to completion', async () => {
      const result = await readFile(join(repoDir, 'result.txt'), 'utf8')
      expect(result.trim()).toBe('DOCKER_FLOW_OK')
    })
  })

  for (const target of REMOTE_TARGETS) {
    const describeTarget = target.enabled ? describe : describe.skip

    describeTarget(`Given a ${target.name} remote deployment`, () => {
      let ctx: E2ETestContext
      let flowFile = ''
      let flowMarkdown = ''
      let logsText = ''

      beforeAll(async () => {
        ctx = await createE2EContext('cli', 'flow', `remote-${target.name}`)
        const res = await ctx.runCli(
          [
            'flow',
            'go',
            'remote-smoke',
            '--remote',
            '--org',
            target.org,
            '--workspace',
            target.workspace,
            '--command',
            'echo "REMOTE_FLOW_OK"',
          ],
          {
            cwd: ctx.workspaceDir,
            env: {
              HOME: ctx.difflabHome,
              DIFFLAB_API_URL: target.url,
              DIFFLAB_API_TOKEN: target.token,
            },
          },
        )
        expect(res.exitCode).toBe(0)
        flowFile = extractFlowFilePath(res.stdout)
        flowMarkdown = await readFile(flowFile, 'utf8')
        logsText = await readFile(join(dirname(flowFile), 'logs.jsonl'), 'utf8')
      }, 120_000)

      afterAll(async () => {
        await ctx?.cleanup()
      })

      it('records remote instance and session metadata in FLOW.md', () => {
        expect(flowMarkdown).toContain('- **Execution:** remote (')
      })

      it('creates a remote flow start entry in logs.jsonl', () => {
        const entry = JSON.parse(logsText.trim()) as { ts: string; msg: string }
        expect(entry.msg).toContain('Remote flow started on')
      })
    })
  }
})

// Helpers ---------------------------------------------------------------------
function extractFlowFilePath(stdout: string): string {
  const match = /->\s+(.+FLOW\.md)/.exec(stdout)
  if (!match?.[1]) {
    throw new Error(`Expected FLOW.md path in CLI stdout, got:\n${stdout}`)
  }
  return match[1].trim()
}

async function waitForFile(path: string, timeoutMs = 8_000): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const text = await readFile(path, 'utf8')
      if (text.trim().length > 0) return text
    } catch {
      // Wait for async mux process to flush file.
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  return await readFile(path, 'utf8')
}

async function isDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync('docker', ['info'])
    return true
  } catch {
    return false
  }
}

async function removeWorkstationContainers(): Promise<void> {
  try {
    const { stdout } = await execFileAsync('docker', [
      'ps',
      '-aq',
      '--filter',
      'name=difflab-workstation-',
    ])
    const ids = stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    if (ids.length > 0) {
      await execFileAsync('docker', ['rm', '-f', ...ids])
    }
  } catch {
    // Ignore cleanup errors when no workstation containers exist.
  }
}
