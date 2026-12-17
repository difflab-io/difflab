import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { extractHarnessSession, parseHarnessSessionPayload } from './parser.js'

// Setup -----------------------------------------------------------------------
const tempDirs: string[] = []

// Tests -----------------------------------------------------------------------
describe('given diffagent-agent-gateway session and log capture parsers', () => {
  it('when extracting a Claude Code Stop hook with a transcript, then session metadata, turn/tool logs, and model usage are captured', async () => {
    // Arrange
    const dir = await makeTempDir()
    const transcript = join(dir, 'claude-session.jsonl')
    await writeFile(
      transcript,
      `${[
        JSON.stringify({
          type: 'user',
          timestamp: '2026-12-17T10:00:00.000Z',
          message: { role: 'user', content: 'Implement native hooks' },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-17T10:01:30.000Z',
          requestId: 'req_1',
          message: {
            id: 'msg_1',
            role: 'assistant',
            model: 'claude-sonnet-4-6-20260201',
            content: [
              { type: 'text', text: 'Inspecting hook adapters.' },
              { type: 'tool_use', name: 'read_file', input: { path: 'adapter.ts' } },
            ],
            usage: { input_tokens: 4_000, output_tokens: 800, cache_read_input_tokens: 1_000 },
          },
        }),
      ].join('\n')}\n`,
      'utf8',
    )

    // Act
    const session = await extractHarnessSession({
      harness: 'claude-code',
      raw: JSON.stringify({
        session_id: 'sess-claude-1',
        hook_event_name: 'Stop',
        cwd: '/repo/difflab',
        transcript_path: transcript,
      }),
    })

    // Assert
    expect(session).not.toBeNull()
    expect(session!.sessionId).toBe('sess-claude-1')
    expect(session!.hookEvent).toBe('Stop')
    expect(session!.cwd).toBe('/repo/difflab')
    expect(session!.startedAt).toBe('2026-12-17T10:00:00.000Z')
    expect(session!.endedAt).toBe('2026-12-17T10:01:30.000Z')
    expect(session!.humanTurns).toBe(1)
    expect(session!.assistantTurns).toBe(1)
    expect(session!.toolCalls).toBe(1)
    expect(session!.entries).toEqual([
      {
        timestamp: '2026-12-17T10:00:00.000Z',
        role: 'user',
        model: null,
        text: 'Implement native hooks',
        toolName: null,
      },
      {
        timestamp: '2026-12-17T10:01:30.000Z',
        role: 'assistant',
        model: 'claude-sonnet-4-6-20260201',
        text: 'Inspecting hook adapters.',
        toolName: null,
      },
      {
        timestamp: '2026-12-17T10:01:30.000Z',
        role: 'tool',
        model: 'claude-sonnet-4-6-20260201',
        text: null,
        toolName: 'read_file',
      },
    ])
    expect(session!.usage?.modelUsage).toHaveLength(1)
    expect(session!.usage?.tokensInput).toBe(4_000)
  })

  it('when parsing an Agy Stop hook payload with inline lastUserInput and workspacePaths, then session metadata and user turn are captured', () => {
    // Arrange
    const payload = JSON.stringify({
      conversationId: 'conv-agy-42',
      workspacePaths: ['/repo/difflab'],
      hookEventName: 'Stop',
      cwd: '/repo/difflab',
      lastUserInput: 'Run tests and fix failures',
    })

    // Act
    const session = parseHarnessSessionPayload(payload, 'agy')

    // Assert
    expect(session).not.toBeNull()
    expect(session!.sessionId).toBe('conv-agy-42')
    expect(session!.workspacePaths).toEqual(['/repo/difflab'])
    expect(session!.humanTurns).toBe(1)
    expect(session!.entries[0]?.text).toBe('Run tests and fix failures')
  })

  it('when given empty or malformed hook payloads, then session capture fails open with null', async () => {
    expect(parseHarnessSessionPayload('', 'codex')).toBeNull()
    expect(parseHarnessSessionPayload('{ bad json', 'codex')).toBeNull()
    expect(await extractHarnessSession({ harness: 'pi', raw: '{}' })).toBeNull()
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// Helpers ---------------------------------------------------------------------
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'diffagent-gateway-session-'))
  tempDirs.push(dir)
  return dir
}
