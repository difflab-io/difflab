import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import {
  extractHarnessTranscriptUsage,
  extractRawHarnessUsage,
  parseRawHarnessUsagePayload,
  resolveAgyTranscriptPath,
} from './parser.js'

// Setup -----------------------------------------------------------------------
const tempDirs: string[] = []

// Tests -----------------------------------------------------------------------
describe('given diffagent-agent-gateway usage and transcript parsers', () => {
  it('when parsing Codex rollout JSONL, then cached_input_tokens are subtracted from input_tokens', async () => {
    // Arrange
    const dir = await makeTempDir()
    const rollout = join(dir, 'codex.jsonl')
    await writeFile(
      rollout,
      `${[
        JSON.stringify({ type: 'turn_context', payload: { model: 'openai/gpt-5-codex' } }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: {
                input_tokens: 15_000,
                cached_input_tokens: 10_000,
                output_tokens: 1_200,
              },
            },
          },
        }),
      ].join('\n')}\n`,
      'utf8',
    )

    // Act
    const parsed = await extractRawHarnessUsage({
      harness: 'codex',
      raw: JSON.stringify({ rollout_path: rollout }),
    })

    // Assert
    expect(parsed?.modelUsage).toEqual([
      {
        harness: 'codex',
        rawModel: 'openai/gpt-5-codex',
        tokensInput: 5_000,
        tokensOutput: 1_200,
        tokensCached: 10_000,
        costUsdMicros: null,
        calls: 1,
      },
    ])
  })

  it('when parsing modelUsage without harness, then harness stays null rather than fabricating a default', () => {
    // Arrange
    const payload = JSON.stringify({
      modelUsage: [{ model: 'gpt-5-codex', tokensInput: 1000, tokensOutput: 200 }],
    })

    // Act
    const parsed = parseRawHarnessUsagePayload(payload)

    // Assert
    expect(parsed?.modelUsage).toEqual([
      {
        harness: null,
        rawModel: 'gpt-5-codex',
        tokensInput: 1000,
        tokensOutput: 200,
        tokensCached: 0,
        costUsdMicros: null,
        calls: 1,
      },
    ])
  })

  it('when parsing an Agy hook payload with conversationId, then top-level transcript tokens and cache_read_tokens are extracted', async () => {
    // Arrange
    const homeDir = await makeTempDir()
    const transcriptPath = resolveAgyTranscriptPath(homeDir, 'conv-agy-1')
    await mkdir(dirname(transcriptPath), { recursive: true })
    await writeFile(
      transcriptPath,
      `${[
        JSON.stringify({
          model: 'gemini-2.5-pro',
          input_tokens: 17_132,
          output_tokens: 22,
          cache_read_tokens: 500,
        }),
        JSON.stringify({
          model: 'gemini-2.5-pro',
          input_tokens: 8_000,
          output_tokens: 180,
          cache_read_tokens: 250,
        }),
      ].join('\n')}\n`,
      'utf8',
    )

    // Act
    const fromHook = await extractRawHarnessUsage({
      harness: 'agy',
      homeDir,
      raw: JSON.stringify({ conversationId: 'conv-agy-1' }),
    })
    const direct = await extractHarnessTranscriptUsage({
      filePath: transcriptPath,
      harness: 'agy',
    })

    // Assert
    expect(fromHook?.tokensInput).toBe(25_132)
    expect(fromHook?.tokensOutput).toBe(202)
    expect(fromHook?.tokensCached).toBe(750)
    expect(fromHook?.modelUsage).toHaveLength(2)
    expect(direct?.tokensInput).toBe(25_132)
  })

  it('when given empty or invalid payloads, then parsers return null fail-open', async () => {
    expect(parseRawHarnessUsagePayload('')).toBeNull()
    expect(parseRawHarnessUsagePayload('{ broken')).toBeNull()
    expect(
      await extractRawHarnessUsage({
        harness: 'agy',
        raw: JSON.stringify({ transcriptPath: '/nonexistent/missing.jsonl' }),
      }),
    ).toBeNull()
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// Helpers ---------------------------------------------------------------------
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'diffagent-gateway-usage-'))
  tempDirs.push(dir)
  return dir
}
