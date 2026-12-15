import { defineViewModel } from 'utils/client'
import { formatHarnessLabel, normalizeHarnessName, shortModelName } from '../identity.js'
import type { EnrichedFlowRun } from './flow-run-vm.js'
import {
  CATEGORICAL_COLORS,
  colorForSeriesKey,
  OTHER_SERIES_COLOR,
  type SliceDimension,
} from './palette.js'

// Types -----------------------------------------------------------------------
export type ModelSpendRow = {
  model: string
  color: string
  runs: number
  tokens: number
  costUsd: number
  avgCostPerRun: number | null
  sharePct: number
  bySlice: Array<{ key: string; label: string; color: string; costUsd: number; sharePct: number }>
}

/** One collapsed segment in a work item's flow chain (for example `autospec ×2`). */

// API -------------------------------------------------------------------------
/** View-model projection aggregating model spend, token counts, run share, and optional slice breakdowns. */
export const ModelSpendViewModel = defineViewModel<
  readonly EnrichedFlowRun[],
  ModelSpendRow[],
  SliceDimension | undefined
>({
  from(runs, sliceBy = 'off') {
    return buildModelSpendBreakdown(runs, sliceBy)
  },
})

/** Build per-model usage & spend breakdown from true `flow_run_model_usage` rows with optional slice-by attribution shares. */
export function buildModelSpendBreakdown(
  runs: readonly EnrichedFlowRun[],
  sliceBy: SliceDimension = 'off',
): ModelSpendRow[] {
  const map = new Map<
    string,
    {
      model: string
      runIds: Set<string>
      tokens: number
      costUsd: number
      sliceSpend: Map<string, { label: string; costUsd: number }>
    }
  >()

  const effectiveSlice = sliceBy === 'model' ? 'off' : sliceBy

  const recordSlice = (
    cur: { sliceSpend: Map<string, { label: string; costUsd: number }> },
    run: EnrichedFlowRun,
    usageHarness: string | null,
    costUsd: number,
  ) => {
    if (effectiveSlice === 'off') return
    const sliceKey =
      effectiveSlice === 'workspace'
        ? run.workspaceKey
        : effectiveSlice === 'repo'
          ? (run.repoSlug ?? 'unscoped')
          : effectiveSlice === 'ownership'
            ? run.ownerType
            : effectiveSlice === 'harness'
              ? (normalizeHarnessName(usageHarness) ?? run.harness ?? 'unrecorded')
              : run.flowName
    const sliceLabel =
      effectiveSlice === 'repo'
        ? run.repoLabel
        : effectiveSlice === 'ownership'
          ? sliceKey === 'team'
            ? 'Team (Autonomous)'
            : 'Individual (Steered)'
          : effectiveSlice === 'harness'
            ? formatHarnessLabel(sliceKey)
            : sliceKey
    const prev = cur.sliceSpend.get(sliceKey)
    if (prev) {
      prev.costUsd += costUsd
    } else {
      cur.sliceSpend.set(sliceKey, { label: sliceLabel, costUsd })
    }
  }

  for (const run of runs) {
    if (run.modelUsage.length > 0) {
      for (const u of run.modelUsage) {
        const key = shortModelName(u.model) || 'unrecorded'
        let cur = map.get(key)
        if (!cur) {
          cur = { model: key, runIds: new Set(), tokens: 0, costUsd: 0, sliceSpend: new Map() }
          map.set(key, cur)
        }
        const uCost = u.costUsdMicros / 1_000_000
        const uTok = u.tokensInput + u.tokensOutput + u.tokensCached
        cur.runIds.add(run.id)
        cur.tokens += uTok
        cur.costUsd += uCost
        recordSlice(cur, run, u.harness, uCost)
      }
      continue
    }

    const key = run.models[0] ? shortModelName(run.models[0]) : 'unrecorded'
    let cur = map.get(key)
    if (!cur) {
      cur = { model: key, runIds: new Set(), tokens: 0, costUsd: 0, sliceSpend: new Map() }
      map.set(key, cur)
    }
    cur.runIds.add(run.id)
    cur.tokens += run.tokens
    cur.costUsd += run.costUsd
    recordSlice(cur, run, run.harness, run.costUsd)
  }

  const raw = [...map.values()]
    .map((r) => ({ ...r, runs: r.runIds.size }))
    .sort((a, b) => b.costUsd - a.costUsd || b.runs - a.runs)
  const totalSpend = Math.max(
    0.0001,
    raw.reduce((sum, r) => sum + r.costUsd, 0),
  )

  const usedModelColors = new Set<string>()
  return raw.map((row) => {
    const rowSpend = Math.max(0.0001, row.costUsd)
    const bySlice = [...row.sliceSpend.entries()]
      .filter(([, s]) => s.costUsd > 0)
      .sort((a, b) => b[1].costUsd - a[1].costUsd)
      .map(([sliceKey, s]) => ({
        key: sliceKey,
        label: s.label,
        color: colorForSeriesKey(sliceKey, effectiveSlice),
        costUsd: s.costUsd,
        sharePct: Math.min(100, (s.costUsd / rowSpend) * 100),
      }))

    let modelColor: string
    if (row.model === 'unrecorded') {
      modelColor = OTHER_SERIES_COLOR
    } else {
      const preferred = colorForSeriesKey(row.model, 'model')
      modelColor = usedModelColors.has(preferred)
        ? (CATEGORICAL_COLORS.find((c) => !usedModelColors.has(c)) ?? preferred)
        : preferred
      usedModelColors.add(modelColor)
    }

    return {
      model: row.model,
      color: modelColor,
      runs: row.runs,
      tokens: row.tokens,
      costUsd: row.costUsd,
      avgCostPerRun: row.costUsd > 0 && row.runs > 0 ? row.costUsd / row.runs : null,
      sharePct: row.costUsd > 0 ? Math.min(100, (row.costUsd / totalSpend) * 100) : 0,
      bySlice,
    }
  })
}
