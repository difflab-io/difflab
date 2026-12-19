import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, FlowRunModel } from 'difflab-db'
import { buildHarnessHookDescriptor } from './harness-hooks.js'
import {
  normalizeHarnessId,
  parseHarnessUsagePayload,
  runMetricsHook,
  SUPPORTED_HARNESSES,
} from './metrics-hook.js'

// Setup -----------------------------------------------------------------------
let tempHome = ''
let runId = ''

beforeAll(async () => {
  tempHome = await mkdtemp(join(tmpdir(), 'difflab-cli-metrics-'))
  const db = await DifflabDb.open({ mode: 'local', stateDir: tempHome })
  try {
    const started = await db.sqliteMetrics!.startFlowRun({
      workspaceKey: 'DIFFLAB',
      repoSlug: 'github.com--difflab-io--difflab',
      flowName: 'autospec',
      startedAt: '2026-12-09T01:00:00.000Z',
    })
    runId = started.flowRunId
    await db.sqliteMetrics!.recordPhaseEvent({
      flowRunId: runId,
      phaseName: 'implement',
      phaseStatus: 'completed',
      currentStep: 2,
      totalSteps: 4,
    })
    await db.sqliteMetrics!.finishFlowRun({
      flowRunId: runId,
      status: 'succeeded',
      endedAt: '2026-12-09T01:02:00.000Z',
      metricsJson: { executed: true },
    })
  } finally {
    await db.close()
  }
})

// Tests -----------------------------------------------------------------------
describe('given difflab metrics hook and harness hook descriptors', () => {
  it('when normalizing harness identifiers, then canonical slugs pass through and legacy claude maps to claude-code', () => {
    expect(SUPPORTED_HARNESSES).toEqual(['agy', 'claude-code', 'codex', 'cursor', 'opencode', 'pi'])
    expect(normalizeHarnessId('claude')).toBe('claude-code')
    expect(normalizeHarnessId('claude-code')).toBe('claude-code')
    expect(normalizeHarnessId('agy')).toBe('agy')
    expect(normalizeHarnessId('unknown-agent')).toBeNull()
  })

  it('when usage payload is flat JSON without model, then tokens and cost attach to flow_runs', async () => {
    // Arrange
    const payload = JSON.stringify({
      usage: {
        input_tokens: 12000,
        output_tokens: 3400,
        cache_read_input_tokens: 5000,
        cost_usd: 0.042,
      },
    })

    // Act
    const result = await runMetricsHook({
      harness: 'claude',
      flowRunId: runId,
      home: tempHome,
      stdinText: payload,
    })

    // Assert
    expect(result).toEqual({ attached: true, flowRunId: runId })

    const db = await DifflabDb.open({ mode: 'local', stateDir: tempHome })
    try {
      const row = await db.metrics.getFlowRunById('local', runId)
      expect(row?.tokensInput).toBe(12000)
      expect(row?.tokensOutput).toBe(3400)
      expect(row?.tokensCached).toBe(5000)
      expect(row?.costUsdMicros).toBe(42000)
      const parsed = FlowRunModel.parseMetricsJson(row?.metricsJson)
      expect(parsed?.currentStep).toBe(2)
      expect(parsed?.totalSteps).toBe(4)
    } finally {
      await db.close()
    }
  })

  it('when given a Claude Code transcript_path with multiple models, then per-model flow_run_model_usage rows and pricing estimates persist', async () => {
    // Arrange
    const transcriptFile = join(tempHome, 'claude-transcript.jsonl')
    const lines = [
      JSON.stringify({
        type: 'assistant',
        requestId: 'req_1',
        message: {
          id: 'msg_1',
          model: 'claude-sonnet-4-6-20260201',
          usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000 },
        },
      }),
      // Streaming update for same msg_1 replaces previous frame instead of double-counting.
      JSON.stringify({
        type: 'assistant',
        requestId: 'req_1',
        message: {
          id: 'msg_1',
          model: 'claude-sonnet-4-6-20260201',
          usage: { input_tokens: 10000, output_tokens: 2000, cache_read_input_tokens: 4000 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        requestId: 'req_2',
        message: {
          id: 'msg_2',
          model: 'claude-haiku-4-5-20260101',
          usage: { input_tokens: 5000, output_tokens: 1000, cache_read_input_tokens: 0 },
        },
      }),
    ]
    await writeFile(transcriptFile, `${lines.join('\n')}\n`, 'utf8')

    // Act
    const result = await runMetricsHook({
      harness: 'claude-code',
      flowRunId: runId,
      home: tempHome,
      stdinText: JSON.stringify({
        session_id: 'sess-1',
        hook_event_name: 'Stop',
        transcript_path: transcriptFile,
      }),
    })

    // Assert
    expect(result).toEqual({ attached: true, flowRunId: runId })
    const db = await DifflabDb.open({ mode: 'local', stateDir: tempHome })
    try {
      const modelRows = await db.sqliteMetrics!.listModelUsageForRuns([runId])
      expect(modelRows).toHaveLength(2)
      const sonnet = modelRows.find((r) => r.model === 'claude-sonnet-4.6')
      const haiku = modelRows.find((r) => r.model === 'claude-haiku-4.5')
      expect(sonnet).toMatchObject({
        harness: 'claude-code',
        tokensInput: 10000,
        tokensOutput: 2000,
        tokensCached: 4000,
        calls: 1,
      })
      expect(sonnet!.costUsdMicros).toBeGreaterThan(0)
      expect(haiku).toMatchObject({
        harness: 'claude-code',
        tokensInput: 5000,
        tokensOutput: 1000,
        tokensCached: 0,
        calls: 1,
      })
      expect(haiku!.costUsdMicros).toBeGreaterThan(0)
    } finally {
      await db.close()
    }
  })

  it('when usage metadata is missing or invalid, then hook fails open without error', async () => {
    expect(parseHarnessUsagePayload('')).toBeNull()
    expect(parseHarnessUsagePayload('not-json')).toBeNull()

    const result = await runMetricsHook({
      harness: 'cursor',
      flowRunId: runId,
      home: tempHome,
      stdinText: '',
    })
    expect(result).toEqual({ attached: false, flowRunId: null })
  })

  it('when DIFFLAB_JOB_DIR is set without local.sqlite, then runMetricsHook writes hook-usage.json for the orchestrator', async () => {
    // Arrange
    const jobDir = await mkdtemp(join(tmpdir(), 'difflab-hook-job-'))
    const emptyHome = await mkdtemp(join(tmpdir(), 'difflab-hook-no-db-'))
    try {
      // Act
      const result = await runMetricsHook({
        harness: 'claude-code',
        home: emptyHome,
        env: { DIFFLAB_JOB_DIR: jobDir },
        stdinText: JSON.stringify({
          modelUsage: [
            {
              model: 'anthropic/claude-sonnet-4-6-20250514',
              tokensInput: 4000,
              tokensOutput: 800,
              tokensCached: 1200,
              costUsdMicros: 25_000,
              calls: 2,
            },
          ],
        }),
      })

      // Assert
      expect(result).toEqual({ attached: false, flowRunId: null })
      const snapshot = JSON.parse(await readFile(join(jobDir, 'hook-usage.json'), 'utf8')) as {
        harness: string
        tokensInput: number
        tokensOutput: number
        tokensCached: number
        costUsdMicros: number
        modelUsage: Array<{ harness: string; model: string; turns: number }>
      }
      expect(snapshot.harness).toBe('claude-code')
      expect(snapshot.tokensInput).toBe(4000)
      expect(snapshot.tokensOutput).toBe(800)
      expect(snapshot.tokensCached).toBe(1200)
      expect(snapshot.costUsdMicros).toBe(25_000)
      expect(snapshot.modelUsage).toHaveLength(1)
      expect(snapshot.modelUsage[0]).toMatchObject({
        harness: 'claude-code',
        model: 'claude-sonnet-4.6',
        turns: 2,
      })
    } finally {
      await rm(jobDir, { recursive: true, force: true })
      await rm(emptyHome, { recursive: true, force: true })
    }
  })

  it('when building hook descriptors for all 6 harnesses, then each invokes difflab metrics hook with zero external packages', () => {
    for (const harness of SUPPORTED_HARNESSES) {
      const desc = buildHarnessHookDescriptor(harness)
      expect(desc.command).toBe(`difflab metrics hook --harness ${harness}`)
      if (harness === 'opencode' || harness === 'pi') {
        expect(desc.kind).toBe('local_shim')
        expect(desc.shimContent).toContain(`"--harness","${harness}"`)
      } else {
        expect(desc.kind).toBe('shell_hook')
      }
    }
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  if (tempHome) await rm(tempHome, { recursive: true, force: true })
})
