import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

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
        ['flow', 'go', 'signed-in-local', '--mux', 'herdr', '--command', 'echo "WORK_DONE"'],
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
