import { afterEach, describe, expect, it } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultUserConfig } from 'difflab-config'
import {
  AgyHarnessAdapter,
  DEFAULT_HARNESS_ENTRIES,
  getHarnessAdapter,
  type HarnessCommandSpec,
} from './adapter.js'
import { HarnessOrchestrator } from './orchestrator.js'

// Setup -----------------------------------------------------------------------
const tempDirs: string[] = []

// Tests -----------------------------------------------------------------------
describe('given per-harness configuration for agy, claude, codex, opencode, pi, and cursor', () => {
  describe('when building exec arguments', () => {
    it('then each adapter applies configured permissionMode, outputFormat, binary, and extraArgs', () => {
      // Arrange
      const defaults = DEFAULT_HARNESS_ENTRIES

      // Act
      const agy = getHarnessAdapter('agy').buildExecCommand({
        prompt: 'review pr',
        config: { ...defaults.agy, binary: '/custom/agy', extraArgs: ['--model', 'pro'] },
      })
      const claude = getHarnessAdapter('claude').buildExecCommand({
        prompt: 'review pr',
        config: { ...defaults.claude, extraArgs: ['--max-turns', '5'] },
      })
      const codex = getHarnessAdapter('codex').buildExecCommand({
        prompt: 'review pr',
        config: { ...defaults.codex, permissionMode: 'full-auto' },
      })
      const opencode = getHarnessAdapter('opencode').buildExecCommand({
        prompt: 'review pr',
        config: defaults.opencode,
      })
      const pi = getHarnessAdapter('pi').buildExecCommand({
        prompt: 'review pr',
        config: defaults.pi,
      })
      const cursor = getHarnessAdapter('cursor').buildExecCommand({
        prompt: 'review pr',
        config: defaults.cursor,
      })

      // Assert
      expect(agy).toEqual({
        bin: '/custom/agy',
        args: [
          '--dangerously-skip-permissions',
          '--output-format',
          'stream-json',
          '--model',
          'pro',
          '--print',
          'review pr',
        ],
      })
      expect(claude.args).toContain('--dangerously-skip-permissions')
      expect(claude.args).toContain('--output-format')
      expect(claude.args).toContain('--max-turns')
      expect(codex.args).toEqual([
        'exec',
        '--full-auto',
        '--skip-git-repo-check',
        '--json',
        'review pr',
      ])
      expect(opencode.args).toEqual(['run', '--format', 'json', 'review pr'])
      expect(pi.args).toEqual(['--print', '--mode', 'json', 'review pr'])
      expect(cursor.args).toEqual([
        '--print',
        '--force',
        '--output-format',
        'stream-json',
        'review pr',
      ])
    })
  })

  describe('when parsing agy stream-json events', () => {
    it('then it formats [conversation: <id>], live text deltas, active/done tool steps, and final duration summary matching agyf', () => {
      // Arrange
      const agy = new AgyHarnessAdapter()
      const lines = [
        JSON.stringify({ type: 'init', conversation_id: 'conv-abc-123' }),
        JSON.stringify({ type: 'text_delta', text: 'Checking diff... ' }),
        JSON.stringify({ type: 'step_start', step_index: 1, step_type: 'read_file' }),
        JSON.stringify({ type: 'step_done', step_index: 1, step_type: 'read_file' }),
        JSON.stringify({ type: 'result', status: 'completed', duration_ms: 4200 }),
      ]

      // Act
      const formatted = lines
        .map((line) => agy.parseStreamLine(line))
        .filter((ev): ev is NonNullable<typeof ev> => ev !== null)
        .map((ev) => agy.formatDisplayEvent(ev))
        .join('')

      // Assert
      expect(formatted).toContain('[conversation: conv-abc-123]')
      expect(formatted).toContain('Checking diff... ')
      expect(formatted).toContain('[step #1 read_file] ...')
      expect(formatted).toContain('[step #1 read_file] done')
      expect(formatted).toContain('[result: completed in 4.2s]')
    })

    it('then it also parses real agy event-based stream-json frames including token usage', () => {
      const agy = new AgyHarnessAdapter()
      const initEv = agy.parseStreamLine(
        JSON.stringify({ event: 'init', conversation_id: 'real-conv-99' }),
      )
      const deltaEv = agy.parseStreamLine(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_index: 1,
            state: 'ACTIVE',
            step_type: 'agent_response',
            text_delta: 'OK',
          },
        }),
      )
      const resultEv = agy.parseStreamLine(
        JSON.stringify({
          event: 'result',
          result: {
            conversation_id: 'real-conv-99',
            status: 'SUCCESS',
            duration_seconds: 7.9,
            usage: { input_tokens: 17132, output_tokens: 22, cache_read_tokens: 500 },
          },
        }),
      )
      expect(initEv).toEqual({ type: 'init', conversationId: 'real-conv-99' })
      expect(deltaEv).toEqual({ type: 'text_delta', text: 'OK' })
      expect(resultEv).toEqual({
        type: 'result',
        status: 'success',
        durationSeconds: 7.9,
        usage: { tokensInput: 17132, tokensOutput: 22, tokensCached: 500 },
      })
    })
  })
})

describe('given persistent mode with postRun resume-interactive and a captured conversationId', () => {
  it('then HarnessOrchestrator finishes final difflab sync and writes exit.json before invoking the interactive resume command', async () => {
    // Arrange
    const dir = await createTempDir()
    const fakeAgy = join(dir, 'fake-agy.sh')
    await writeFile(
      fakeAgy,
      [
        '#!/usr/bin/env bash',
        'echo \'{"type":"init","conversation_id":"conv-persist-9"}\'',
        'echo \'{"type":"text_delta","text":"All checks passed."}\'',
        'echo \'{"type":"result","status":"completed","duration_ms":1500}\'',
      ].join('\n'),
      'utf8',
    )
    await chmod(fakeAgy, 0o755)

    const jobDir = join(dir, 'job-1')
    const order: string[] = []
    let capturedResume: HarnessCommandSpec | null = null
    let exitJsonAtResumeTime: string | null = null

    const defaults = defaultUserConfig().harnesses
    const orchestrator = HarnessOrchestrator.create()

    // Act
    const result = await orchestrator.run({
      jobId: 'job-1',
      harness: 'agy',
      harnessesConfig: {
        ...defaults,
        agy: { ...DEFAULT_HARNESS_ENTRIES.agy, binary: fakeAgy, postRun: 'resume-interactive' },
      },
      prompt: '/difflab-flow go autoreview',
      jobDir,
      cwd: dir,
      writeOutput: () => {},
      runSync: async () => {
        order.push('sync')
      },
      spawnResume: async (spec) => {
        order.push('resume')
        capturedResume = spec
        exitJsonAtResumeTime = await readFile(join(jobDir, 'exit.json'), 'utf8')
        return 0
      },
    })

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.conversationId).toBe('conv-persist-9')
    expect(result.synced).toBe(true)
    expect(result.resumed).toBe(true)
    expect(order).toEqual(['sync', 'resume'])
    expect(exitJsonAtResumeTime).not.toBeNull()
    expect(JSON.parse(exitJsonAtResumeTime!).conversationId).toBe('conv-persist-9')
    expect(capturedResume as HarnessCommandSpec | null).toEqual({
      bin: fakeAgy,
      args: ['--dangerously-skip-permissions', '--conversation', 'conv-persist-9'],
    })
  })
})

describe('given ephemeral mode (--ephemeral / --once) or postRun exit', () => {
  it('then HarnessOrchestrator forces exit after blocking final sync without invoking interactive resume', async () => {
    // Arrange
    const dir = await createTempDir()
    const fakeClaude = join(dir, 'fake-claude.sh')
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env bash',
        'echo \'{"type":"system","subtype":"init","session_id":"sess-ephem-1"}\'',
        'echo \'{"type":"result","subtype":"success","duration_ms":800}\'',
      ].join('\n'),
      'utf8',
    )
    await chmod(fakeClaude, 0o755)

    const jobDir = join(dir, 'job-ephem')
    let resumeCalled = false
    const defaults = defaultUserConfig().harnesses
    const orchestrator = HarnessOrchestrator.create()

    // Act
    const result = await orchestrator.run({
      jobId: 'job-ephem',
      harness: 'claude',
      harnessesConfig: {
        ...defaults,
        claude: {
          ...DEFAULT_HARNESS_ENTRIES.claude,
          binary: fakeClaude,
          postRun: 'resume-interactive',
        },
      },
      prompt: '/difflab-flow go autoreview',
      jobDir,
      cwd: dir,
      ephemeral: true,
      writeOutput: () => {},
      runSync: async () => {},
      spawnResume: async () => {
        resumeCalled = true
        return 0
      },
    })

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.conversationId).toBe('sess-ephem-1')
    expect(result.synced).toBe(true)
    expect(result.resumed).toBe(false)
    expect(resumeCalled).toBe(false)
    const exitJson = JSON.parse(await readFile(result.exitPath, 'utf8')) as {
      exitCode: number
      conversationId: string
    }
    expect(exitJson.exitCode).toBe(0)
    expect(exitJson.conversationId).toBe('sess-ephem-1')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

// Helpers ---------------------------------------------------------------------
async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'difflab-harness-spec-'))
  tempDirs.push(dir)
  return dir
}
