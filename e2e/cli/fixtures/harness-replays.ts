import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Constants -------------------------------------------------------------------
/** All six coding harnesses verified by deterministic replay E2E tests. */
export const REPLAY_HARNESSES = ['agy', 'claude-code', 'codex', 'cursor', 'opencode', 'pi'] as const

/** Malformed and empty stdin payloads verified to fail open across all harnesses. */
export const MALFORMED_HOOK_PAYLOADS = [
  { label: 'empty-stdin', stdin: '' },
  { label: 'malformed-json', stdin: '{ not valid json' },
  { label: 'empty-object', stdin: '{}' },
  {
    label: 'missing-transcript',
    stdin: JSON.stringify({
      session_id: 'missing-1',
      transcript_path: '/nonexistent/path/missing-transcript.jsonl',
    }),
  },
] as const

// Types -----------------------------------------------------------------------
/** Supported harness identifier in replay fixtures. */
export type ReplayHarness = (typeof REPLAY_HARNESSES)[number]

/** Expected per-model token row asserted in `local.sqlite` (`flow_run_model_usage`). */
export type ExpectedModelUsageRow = {
  harness: ReplayHarness
  model: string
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  calls: number
  exactCostUsdMicros?: number
}

/** Materialized replay fixture for one shell-hook harness (`agy`, `claude-code`, `codex`, `cursor`). */
export type ShellHarnessReplay = {
  harness: 'agy' | 'claude-code' | 'codex' | 'cursor'
  transcriptPath: string
  stdinPayload: string
  expectedRows: ExpectedModelUsageRow[]
}

/** Recorded OpenCode plugin replay events fed to the installed `difflab-metrics.js` plugin. */
export type OpenCodeReplay = {
  harness: 'opencode'
  events: Array<{ type: string; properties: Record<string, unknown> }>
  expectedRows: ExpectedModelUsageRow[]
}

/** Recorded Pi extension replay payload fed to the installed `difflab-metrics.js` extension. */
export type PiReplay = {
  harness: 'pi'
  agentEndEvent: Record<string, unknown>
  expectedRows: ExpectedModelUsageRow[]
}

// API -------------------------------------------------------------------------
/** Materialize deterministic recorded JSONL transcripts and stdin hook payloads for all four shell-hook harnesses. */
export async function createShellHarnessReplays(
  replaysDir: string,
  workspacePath: string,
): Promise<Record<ShellHarnessReplay['harness'], ShellHarnessReplay>> {
  await mkdir(replaysDir, { recursive: true })

  // 1. Agy Stop hook + recorded JSONL transcript (Gemini usageMetadata + Claude usage).
  const agyTranscript = join(replaysDir, 'agy-transcript.jsonl')
  await writeFile(
    agyTranscript,
    `${[
      JSON.stringify({
        stepIdx: 1,
        modelName: 'google/gemini-2.5-pro',
        usageMetadata: {
          promptTokenCount: 14_000,
          candidatesTokenCount: 2_200,
          cachedContentTokenCount: 6_000,
        },
      }),
      JSON.stringify({
        stepIdx: 2,
        modelName: 'google/gemini-2.5-pro',
        usageMetadata: {
          promptTokenCount: 6_000,
          candidatesTokenCount: 800,
          cachedContentTokenCount: 4_000,
        },
      }),
      JSON.stringify({
        stepIdx: 3,
        model: 'anthropic/claude-sonnet-4-6-20260201',
        usage: {
          input_tokens: 5_000,
          output_tokens: 1_500,
          cache_read_input_tokens: 2_000,
        },
      }),
    ].join('\n')}\n`,
    'utf8',
  )

  // 2. Claude Code Stop hook + recorded JSONL transcript (deduplicated streaming frame + Haiku subagent).
  const claudeTranscript = join(replaysDir, 'claude-code-transcript.jsonl')
  await writeFile(
    claudeTranscript,
    `${[
      JSON.stringify({
        type: 'assistant',
        requestId: 'req_sonnet_1',
        message: {
          id: 'msg_sonnet_1',
          model: 'claude-sonnet-4-6-20260201',
          usage: { input_tokens: 2_000, output_tokens: 400, cache_read_input_tokens: 1_000 },
        },
      }),
      // Final streaming frame for msg_sonnet_1 supersedes the partial frame above.
      JSON.stringify({
        type: 'assistant',
        requestId: 'req_sonnet_1',
        message: {
          id: 'msg_sonnet_1',
          model: 'claude-sonnet-4-6-20260201',
          usage: { input_tokens: 18_000, output_tokens: 3_600, cache_read_input_tokens: 12_000 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        requestId: 'req_haiku_2',
        message: {
          id: 'msg_haiku_2',
          model: 'claude-haiku-4-5-20260101',
          usage: { input_tokens: 4_500, output_tokens: 900, cache_read_input_tokens: 1_500 },
        },
      }),
    ].join('\n')}\n`,
    'utf8',
  )

  // 3. Codex Stop hook + recorded rollout JSONL (turn_context + token_count subtracting cached_input_tokens).
  const codexTranscript = join(replaysDir, 'codex-rollout.jsonl')
  await writeFile(
    codexTranscript,
    `${[
      JSON.stringify({
        type: 'turn_context',
        payload: { model: 'openai/gpt-5-codex' },
      }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: {
              input_tokens: 25_000,
              cached_input_tokens: 15_000,
              output_tokens: 2_800,
            },
          },
        },
      }),
      JSON.stringify({
        type: 'turn_context',
        payload: { model: 'openai/gpt-5-mini' },
      }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: {
              input_tokens: 6_000,
              cached_input_tokens: 2_000,
              output_tokens: 600,
            },
          },
        },
      }),
    ].join('\n')}\n`,
    'utf8',
  )

  // 4. Cursor stop hook + recorded JSONL transcript.
  const cursorTranscript = join(replaysDir, 'cursor-transcript.jsonl')
  await writeFile(
    cursorTranscript,
    `${[
      JSON.stringify({
        model: 'anthropic/claude-opus-4-6-20260201',
        usage: {
          prompt_tokens: 9_000,
          completion_tokens: 1_800,
          cached_tokens: 3_000,
        },
      }),
    ].join('\n')}\n`,
    'utf8',
  )

  return {
    agy: {
      harness: 'agy',
      transcriptPath: agyTranscript,
      stdinPayload: JSON.stringify({
        conversationId: 'conv-agy-replay-1',
        workspacePaths: [workspacePath],
        transcriptPath: agyTranscript,
        modelName: 'auto',
        hookEventName: 'Stop',
        terminationReason: 'NO_TOOL_CALL',
        cwd: workspacePath,
      }),
      expectedRows: [
        {
          harness: 'agy',
          model: 'gemini-2.5-pro',
          tokensInput: 20_000,
          tokensOutput: 3_000,
          tokensCached: 10_000,
          calls: 2,
        },
        {
          harness: 'agy',
          model: 'claude-sonnet-4.6',
          tokensInput: 5_000,
          tokensOutput: 1_500,
          tokensCached: 2_000,
          calls: 1,
        },
      ],
    },
    'claude-code': {
      harness: 'claude-code',
      transcriptPath: claudeTranscript,
      stdinPayload: JSON.stringify({
        session_id: 'sess-claude-replay-1',
        transcript_path: claudeTranscript,
        cwd: workspacePath,
        hook_event_name: 'Stop',
      }),
      expectedRows: [
        {
          harness: 'claude-code',
          model: 'claude-sonnet-4.6',
          tokensInput: 18_000,
          tokensOutput: 3_600,
          tokensCached: 12_000,
          calls: 1,
        },
        {
          harness: 'claude-code',
          model: 'claude-haiku-4.5',
          tokensInput: 4_500,
          tokensOutput: 900,
          tokensCached: 1_500,
          calls: 1,
        },
      ],
    },
    codex: {
      harness: 'codex',
      transcriptPath: codexTranscript,
      stdinPayload: JSON.stringify({
        session_id: 'sess-codex-replay-1',
        rollout_path: codexTranscript,
        cwd: workspacePath,
        hook_event_name: 'Stop',
      }),
      expectedRows: [
        {
          harness: 'codex',
          model: 'gpt-5-codex',
          tokensInput: 10_000,
          tokensOutput: 2_800,
          tokensCached: 15_000,
          calls: 1,
        },
        {
          harness: 'codex',
          model: 'gpt-5-mini',
          tokensInput: 4_000,
          tokensOutput: 600,
          tokensCached: 2_000,
          calls: 1,
        },
      ],
    },
    cursor: {
      harness: 'cursor',
      transcriptPath: cursorTranscript,
      stdinPayload: JSON.stringify({
        conversation_id: 'conv-cursor-replay-1',
        transcript_path: cursorTranscript,
        status: 'completed',
      }),
      expectedRows: [
        {
          harness: 'cursor',
          model: 'claude-opus-4.6',
          tokensInput: 9_000,
          tokensOutput: 1_800,
          tokensCached: 3_000,
          calls: 1,
        },
      ],
    },
  }
}

/** Build deterministic recorded OpenCode plugin events (`message.updated` + `session.idle`). */
export function createOpenCodeReplay(): OpenCodeReplay {
  return {
    harness: 'opencode',
    events: [
      {
        type: 'message.updated',
        properties: {
          info: {
            id: 'oc_msg_1',
            sessionID: 'oc_sess_replay_1',
            role: 'assistant',
            modelID: 'anthropic/claude-sonnet-4-6-20260201',
            tokens: { input: 11_000, output: 2_400, cache: { read: 5_000, write: 0 } },
            cost: 0.0705,
          },
        },
      },
      {
        type: 'message.updated',
        properties: {
          info: {
            id: 'oc_msg_2',
            sessionID: 'oc_sess_replay_1',
            role: 'assistant',
            modelID: 'openai/gpt-5-codex',
            tokens: { input: 7_000, output: 1_400, cache: { read: 3_000, write: 0 } },
            cost: 0,
          },
        },
      },
      {
        type: 'session.idle',
        properties: { sessionID: 'oc_sess_replay_1' },
      },
    ],
    expectedRows: [
      {
        harness: 'opencode',
        model: 'claude-sonnet-4.6',
        tokensInput: 11_000,
        tokensOutput: 2_400,
        tokensCached: 5_000,
        calls: 1,
        exactCostUsdMicros: 70_500,
      },
      {
        harness: 'opencode',
        model: 'gpt-5-codex',
        tokensInput: 7_000,
        tokensOutput: 1_400,
        tokensCached: 3_000,
        calls: 1,
      },
    ],
  }
}

/** Build deterministic recorded Pi `agent_end` message replay payload. */
export function createPiReplay(): PiReplay {
  return {
    harness: 'pi',
    agentEndEvent: {
      messages: [
        { role: 'user', content: 'Implement DIFF-384' },
        {
          role: 'assistant',
          model: 'openai/gpt-5-codex',
          usage: {
            input: 8_500,
            output: 1_900,
            cacheRead: 4_500,
            cost: { total: 0.0382 },
          },
        },
        {
          role: 'assistant',
          model: 'anthropic/claude-sonnet-4-6-20260201',
          usage: {
            input: 6_000,
            output: 1_200,
            cacheRead: 2_000,
            cost: { total: 0.0366 },
          },
        },
      ],
    },
    expectedRows: [
      {
        harness: 'pi',
        model: 'gpt-5-codex',
        tokensInput: 8_500,
        tokensOutput: 1_900,
        tokensCached: 4_500,
        calls: 1,
        exactCostUsdMicros: 38_200,
      },
      {
        harness: 'pi',
        model: 'claude-sonnet-4.6',
        tokensInput: 6_000,
        tokensOutput: 1_200,
        tokensCached: 2_000,
        calls: 1,
        exactCostUsdMicros: 36_600,
      },
    ],
  }
}
