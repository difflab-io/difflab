import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, parseFlowRunMetrics } from 'difflab-db'
import { parseHarnessUsagePayload, runMetricsHook, SUPPORTED_HARNESSES } from './metrics.js'
import { buildHarnessHookDescriptor } from '../services/harness-hooks.js'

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
  it('when usage payload is valid JSON, then tokens and cost attach to local.sqlite', async () => {
    const result = await runMetricsHook({
      harness: 'claude',
      flowRunId: runId,
      home: tempHome,
      stdinText: JSON.stringify({
        usage: {
          input_tokens: 12000,
          output_tokens: 3400,
          cache_read_input_tokens: 5000,
          cost_usd: 0.042,
        },
      }),
    })

    expect(result).toEqual({ attached: true, flowRunId: runId })

    const db = await DifflabDb.open({ mode: 'local', stateDir: tempHome })
    try {
      const row = await db.metrics.getFlowRunById('local', runId)
      expect(row?.tokensInput).toBe(12000)
      expect(row?.tokensOutput).toBe(3400)
      expect(row?.tokensCached).toBe(5000)
      expect(row?.costUsdMicros).toBe(42000)
      const parsed = parseFlowRunMetrics(row?.metricsJson)
      expect(parsed?.currentStep).toBe(2)
      expect(parsed?.totalSteps).toBe(4)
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

  it('when building hook descriptors for all 6 harnesses, then each invokes difflab metrics hook with zero external packages', () => {
    for (const harness of SUPPORTED_HARNESSES) {
      const desc = buildHarnessHookDescriptor(harness)
      expect(desc.command).toBe(`difflab metrics hook --harness ${harness}`)
      if (harness === 'opencode' || harness === 'pi') {
        expect(desc.kind).toBe('local_shim')
        expect(desc.shimContent).toContain(`'--harness', '${harness}'`)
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
