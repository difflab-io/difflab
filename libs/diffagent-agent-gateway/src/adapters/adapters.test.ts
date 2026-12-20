import { describe, expect, it } from 'bun:test'
import {
  DEFAULT_HARNESS_ENTRIES,
  getHarnessAdapter,
  resolveHarnessEntryConfig,
  resolveHarnessKind,
} from './index.js'

// Tests -----------------------------------------------------------------------
describe('given diffagent-agent-gateway coding harness adapters', () => {
  describe('when resolving harness configuration and auto-probing binaries', () => {
    it('then resolves the first available binary in priority order and merges overrides', () => {
      const harnesses = {
        default: 'auto' as const,
        codex: { binary: 'custom-codex', extraArgs: ['--model', 'o3'] },
      }
      const resolved = resolveHarnessKind('auto', harnesses, (bin) => bin === 'custom-codex')
      expect(resolved).toBe('codex')

      const entry = resolveHarnessEntryConfig('codex', harnesses)
      expect(entry.binary).toBe('custom-codex')
      expect(entry.extraArgs).toEqual(['--model', 'o3'])
      expect(entry.outputFormat).toBe(DEFAULT_HARNESS_ENTRIES.codex.outputFormat)
    })
  })

  describe('when building exec and resume commands across all six harnesses', () => {
    it('then builds expected CLI invocations and resume flags', () => {
      const agy = getHarnessAdapter('agy')
      expect(
        agy.buildExecCommand({ prompt: 'review PR', config: DEFAULT_HARNESS_ENTRIES.agy }),
      ).toEqual({
        bin: 'agy',
        args: [
          '--dangerously-skip-permissions',
          '--output-format',
          'stream-json',
          '--print',
          'review PR',
        ],
      })
      expect(agy.buildResumeCommand('conv-1', DEFAULT_HARNESS_ENTRIES.agy)).toEqual({
        bin: 'agy',
        args: ['--dangerously-skip-permissions', '--conversation', 'conv-1'],
      })

      const claude = getHarnessAdapter('claude')
      expect(claude.buildResumeCommand('sess-2', DEFAULT_HARNESS_ENTRIES.claude)).toEqual({
        bin: 'claude',
        args: ['--dangerously-skip-permissions', '--resume', 'sess-2'],
      })

      const codex = getHarnessAdapter('codex')
      expect(codex.buildResumeCommand('thr-3', DEFAULT_HARNESS_ENTRIES.codex)).toEqual({
        bin: 'codex',
        args: ['resume', 'thr-3'],
      })

      expect(
        getHarnessAdapter('pi').buildResumeCommand('sess-pi', DEFAULT_HARNESS_ENTRIES.pi),
      ).toBeNull()
    })
  })

  describe('when parsing Pi agent_end stream frames', () => {
    it('then extracts model token counts and USD cost micros', () => {
      const pi = getHarnessAdapter('pi')
      const event = pi.parseStreamLine(
        JSON.stringify({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              model: 'google/gemini-2.5-flash',
              usage: {
                input: 120,
                output: 45,
                cacheRead: 10,
                cacheWrite: 5,
                cost: { total: 0.0025 },
              },
            },
          ],
        }),
      )
      expect(event).toEqual({
        type: 'result',
        status: 'completed',
        usage: {
          model: 'google/gemini-2.5-flash',
          tokensInput: 120,
          tokensOutput: 45,
          tokensCached: 15,
          costUsdMicros: 2500,
        },
      })
    })
  })
})
