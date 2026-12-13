<script lang="ts">
  import { goto } from '$app/navigation'
  import {
    Select,
    SelectContent,
    SelectIndicator,
    SelectItem,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
  } from '@cloudvoyant/helical-svelte'
  import {
    Building2,
    Check,
    ChevronDown,
    Cpu,
    Download,
    FolderGit2,
    Info,
    Layers,
    Terminal,
    UserCheck,
    Workflow,
  } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import {
    bucketLaborSaved,
    buildChildSeries,
    buildMonotoneAreaPath,
    buildMonotoneLinePath,
    buildSparklinePath,
    buildWorkItems,
    computeDiffBlocks,
    computePeriodDelta,
    enrichFlowRuns,
    fmtBucketLabel,
    fmtCompact,
    fmtCurrency,
    fmtInt,
    median,
    niceMax,
    SEMANTIC_COLORS,
    type ChildSeriesSummary,
    type MetricDelta,
    type SliceDimension,
    type WorkItem,
  } from './charts.js'
  import MetricsFilterControls from './MetricsFilterControls.svelte'
  import ModelSpendPanel from './ModelSpendPanel.svelte'
  import { metricsStyles } from './styles.js'
  import WorkItemDetailDrawer from './WorkItemDetailDrawer.svelte'
  import WorkItemsCharts from './WorkItemsCharts.svelte'

  type Props = {
    metrics: MetricsApiPayload
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    fromDate: string
    toDate: string
    ownerType?: 'user' | 'team' | null
    executorType?: 'human' | 'bot' | null
    mine?: boolean
    harness?: string | null
    model?: string | null
    initialSlice?: SliceDimension
  }

  let {
    metrics,
    owner,
    workspaceKey = null,
    repoFilter = null,
    fromDate,
    toDate,
    ownerType = null,
    executorType = null,
    mine = false,
    harness = null,
    model = null,
    initialSlice = 'off',
  }: Props = $props()

  // View toggles (default to 'off' -> All)
  let showFormula = $state(false)
  let sliceBy = $state<SliceDimension>('off')
  $effect(() => {
    if (initialSlice && initialSlice !== 'off') {
      sliceBy = initialSlice
    }
  })
  let costUnit = $state<'usd' | 'tokens'>('usd')
  let laborUnit = $state<'hours' | 'usd'>('hours')
  let scatterPreset = $state<'spend_prs' | 'loc_defect'>('spend_prs')
  let hoveredSeries = $state<string | null>(null)
  let hoveredBucketIdx = $state<number | null>(null)
  let sortCol = $state<'runs' | 'spend' | 'prs' | 'saved' | 'defect' | 'loc'>('runs')
  let sortDir = $state<'desc' | 'asc'>('desc')
  let selectedWorkItem = $state<WorkItem | null>(null)

  const bucketKeys = $derived(metrics.buckets.map((b) => b.bucketStart))

  // Compute available slice dimensions so we only offer Workspace / Repo when >= 2 values exist
  const workspaceChildren = $derived(
    workspaceKey || repoFilter
      ? []
      : buildChildSeries(
          metrics.recentRuns,
          bucketKeys,
          metrics.granularity,
          'workspace',
          metrics.laborSaved.formula,
        ),
  )
  const repoChildren = $derived(
    repoFilter
      ? []
      : buildChildSeries(
          metrics.recentRuns,
          bucketKeys,
          metrics.granularity,
          'repo',
          metrics.laborSaved.formula,
        ),
  )
  const flowChildren = $derived(
    buildChildSeries(
      metrics.recentRuns,
      bucketKeys,
      metrics.granularity,
      'flow',
      metrics.laborSaved.formula,
      metrics.modelUsage,
    ),
  )
  const ownershipChildren = $derived(
    buildChildSeries(
      metrics.recentRuns,
      bucketKeys,
      metrics.granularity,
      'ownership',
      metrics.laborSaved.formula,
      metrics.modelUsage,
    ),
  )
  const harnessChildren = $derived(
    buildChildSeries(
      metrics.recentRuns,
      bucketKeys,
      metrics.granularity,
      'harness',
      metrics.laborSaved.formula,
      metrics.modelUsage,
    ),
  )
  const modelChildren = $derived(
    buildChildSeries(
      metrics.recentRuns,
      bucketKeys,
      metrics.granularity,
      'model',
      metrics.laborSaved.formula,
      metrics.modelUsage,
    ),
  )
  const canSliceWorkspace = $derived(!workspaceKey && !repoFilter && workspaceChildren.length >= 2)
  const canSliceRepo = $derived(!repoFilter && repoChildren.length >= 2)
  const canSliceFlow = $derived(flowChildren.length >= 1)
  const canSliceOwnership = $derived(ownershipChildren.length >= 1)
  const canSliceHarness = $derived(harnessChildren.some((c) => c.key !== 'unrecorded'))
  const canSliceModel = $derived(modelChildren.some((c) => c.key !== 'unrecorded'))

  $effect(() => {
    if (workspaceKey && sliceBy === 'workspace') {
      sliceBy = 'off'
    } else if (!canSliceWorkspace && sliceBy === 'workspace') {
      sliceBy = 'off'
    } else if (!canSliceRepo && sliceBy === 'repo') {
      sliceBy = 'off'
    } else if (!canSliceFlow && sliceBy === 'flow') {
      sliceBy = 'off'
    } else if (!canSliceOwnership && sliceBy === 'ownership') {
      sliceBy = 'off'
    } else if (!canSliceHarness && sliceBy === 'harness') {
      sliceBy = 'off'
    } else if (!canSliceModel && sliceBy === 'model') {
      sliceBy = 'off'
    }
  })

  const effectiveSliceBy = $derived<SliceDimension>(
    sliceBy === 'workspace' && canSliceWorkspace
      ? 'workspace'
      : sliceBy === 'repo' && canSliceRepo
        ? 'repo'
        : sliceBy === 'flow' && canSliceFlow
          ? 'flow'
          : sliceBy === 'ownership' && canSliceOwnership
            ? 'ownership'
            : sliceBy === 'harness' && canSliceHarness
              ? 'harness'
              : sliceBy === 'model' && canSliceModel
                ? 'model'
                : 'off',
  )
  const sliceSelectItems = $derived.by(() => {
    const items: Array<{ value: SliceDimension; label: string }> = [{ value: 'off', label: 'All' }]
    if (canSliceWorkspace) items.push({ value: 'workspace', label: 'Workspace' })
    if (canSliceRepo) items.push({ value: 'repo', label: 'Repo' })
    if (canSliceFlow) items.push({ value: 'flow', label: 'Flow' })
    if (canSliceOwnership) items.push({ value: 'ownership', label: 'Ownership' })
    if (canSliceHarness) items.push({ value: 'harness', label: 'Harness' })
    if (canSliceModel) items.push({ value: 'model', label: 'Model' })
    return items
  })
  const activeSliceLabel = $derived(
    sliceSelectItems.find((i) => i.value === effectiveSliceBy)?.label ?? 'All',
  )
  const childGroupBy = $derived<'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model'>(
    effectiveSliceBy === 'flow'
      ? 'flow'
      : effectiveSliceBy === 'ownership'
        ? 'ownership'
        : effectiveSliceBy === 'harness'
          ? 'harness'
          : effectiveSliceBy === 'model'
            ? 'model'
            : effectiveSliceBy === 'repo' || Boolean(workspaceKey)
              ? 'repo'
              : 'workspace',
  )
  const childGroupLabel = $derived(
    childGroupBy === 'flow'
      ? 'Flow'
      : childGroupBy === 'ownership'
        ? 'Ownership'
        : childGroupBy === 'harness'
          ? 'Harness'
          : childGroupBy === 'model'
            ? 'Model'
            : childGroupBy === 'repo'
              ? 'Repository'
              : 'Workspace',
  )
  const childGroupPluralLabel = $derived(
    childGroupBy === 'flow'
      ? 'Flows'
      : childGroupBy === 'ownership'
        ? 'Ownership'
        : childGroupBy === 'harness'
          ? 'Harnesses'
          : childGroupBy === 'model'
            ? 'Models'
            : childGroupBy === 'repo'
              ? 'Repositories'
              : 'Workspaces',
  )
  const children = $derived(
    childGroupBy === 'flow'
      ? flowChildren
      : childGroupBy === 'ownership'
        ? ownershipChildren
        : childGroupBy === 'harness'
          ? harnessChildren
          : childGroupBy === 'model'
            ? modelChildren
            : childGroupBy === 'repo'
              ? repoChildren
              : workspaceChildren,
  )
  const hasMultipleChildren = $derived(children.length >= 2)
  const effectiveSeriesMode = $derived<'aggregate' | 'children'>(
    effectiveSliceBy !== 'off' && children.length >= 1 ? 'children' : 'aggregate',
  )
  const enrichedRuns = $derived(enrichFlowRuns(metrics.recentRuns, metrics.modelUsage))
  const workItemsSummary = $derived(buildWorkItems(enrichedRuns))

  const totalTokens = $derived(
    metrics.totals.tokensInput + metrics.totals.tokensOutput + metrics.totals.tokensCached,
  )
  const totalSpendUsd = $derived(metrics.totals.costUsdMicros / 1_000_000)
  const hasUsage = $derived(totalTokens > 0 || metrics.totals.costUsdMicros > 0)
  const hasForgePrData = $derived(
    metrics.totals.prsMerged > 0 ||
      metrics.totals.linesAdded > 0 ||
      metrics.totals.linesDeleted > 0,
  )
  const hasBugData = $derived(metrics.totals.bugsTracked > 0 || metrics.totals.defectsCaused > 0)
  const totalDiffBlocks = $derived(
    computeDiffBlocks(metrics.totals.linesAdded, metrics.totals.linesDeleted, 5),
  )

  // Period-over-period deltas
  const latestBucket = $derived(metrics.buckets.at(-1) ?? null)
  const prevBucket = $derived(metrics.buckets.length >= 2 ? (metrics.buckets.at(-2) ?? null) : null)

  const flowsDelta = $derived(
    latestBucket && prevBucket
      ? computePeriodDelta(
          latestBucket.counters.succeeded,
          prevBucket.counters.succeeded,
          'up-good',
        )
      : null,
  )
  const prsDelta = $derived(
    latestBucket && prevBucket
      ? computePeriodDelta(
          latestBucket.counters.prsMerged,
          prevBucket.counters.prsMerged,
          'up-good',
        )
      : null,
  )
  const spendDelta = $derived(
    latestBucket && prevBucket
      ? computePeriodDelta(
          latestBucket.counters.costUsdMicros,
          prevBucket.counters.costUsdMicros,
          'up-bad',
        )
      : null,
  )
  const laborDelta = $derived.by(() => {
    if (!latestBucket || !prevBucket) return null
    const cur = bucketLaborSaved(latestBucket, metrics.laborSaved.formula).hours
    const prev = bucketLaborSaved(prevBucket, metrics.laborSaved.formula).hours
    return computePeriodDelta(cur, prev, 'up-good')
  })
  const defectDelta = $derived.by(() => {
    if (!latestBucket || !prevBucket) return null
    const cur =
      latestBucket.counters.prsMerged > 0
        ? Math.min(1, latestBucket.counters.defectsCaused / latestBucket.counters.prsMerged)
        : 0
    const prev =
      prevBucket.counters.prsMerged > 0
        ? Math.min(1, prevBucket.counters.defectsCaused / prevBucket.counters.prsMerged)
        : 0
    return computePeriodDelta(cur, prev, 'up-bad')
  })

  // Per-bucket derived arrays
  const bucketLaborSeries = $derived(
    metrics.buckets.map((b) => bucketLaborSaved(b, metrics.laborSaved.formula)),
  )
  const bucketCumulativeLabor = $derived.by(() => {
    let accHours = 0
    let accUsd = 0
    return bucketLaborSeries.map((item) => {
      accHours = Math.round((accHours + item.hours) * 10) / 10
      accUsd += item.usd
      return { hours: accHours, usd: accUsd }
    })
  })
  const bucketDefectRates = $derived(
    metrics.buckets.map((b) =>
      b.counters.prsMerged > 0
        ? Math.min(100, (b.counters.defectsCaused / b.counters.prsMerged) * 100)
        : 0,
    ),
  )

  // Airy Linear-style SVG geometry (no Y-axis clutter -> clean full-bleed canvas)
  const CW = 440
  const CH = 176
  const M = { t: 12, r: 14, b: 24, l: 14 }
  const PW = CW - M.l - M.r
  const PH = CH - M.t - M.b

  function bandX(index: number, count: number): { x: number; w: number; cx: number } {
    const safeCount = Math.max(1, count)
    const step = PW / safeCount
    const barW = Math.min(48, Math.max(10, step * 0.42))
    const cx = M.l + step * index + step / 2
    return { x: cx - barW / 2, w: barW, cx }
  }

  function pointX(index: number, count: number): number {
    if (count <= 1) return M.l + PW / 2
    return M.l + (index / (count - 1)) * PW
  }

  function scaleY(val: number, maxVal: number): number {
    const safeMax = Math.max(1e-6, maxVal * 1.08)
    return M.t + PH - (Math.max(0, val) / safeMax) * PH
  }

  function shouldShowDateLabel(idx: number, total: number): boolean {
    if (total <= 4) return true
    if (idx === 0 || idx === total - 1) return true
    if (idx === Math.floor((total - 1) / 2)) return true
    return false
  }

  function dateAnchor(idx: number, total: number): 'start' | 'middle' | 'end' {
    if (total <= 1) return 'middle'
    if (idx === 0) return 'start'
    if (idx === total - 1) return 'end'
    return 'middle'
  }

  // Max domains
  const maxFlows = $derived(Math.max(1, ...metrics.buckets.map((b) => b.counters.runs)))
  const maxCost = $derived(
    Math.max(
      1,
      ...metrics.buckets.map((b) =>
        costUnit === 'usd'
          ? b.counters.costUsdMicros / 1_000_000
          : b.counters.tokensInput + b.counters.tokensOutput + b.counters.tokensCached,
      ),
    ),
  )
  const maxLaborCum = $derived(
    Math.max(1, ...bucketCumulativeLabor.map((l) => (laborUnit === 'hours' ? l.hours : l.usd))),
  )
  const maxDefectPct = $derived(
    Math.min(100, Math.max(20, ...bucketDefectRates, ...children.map((c) => c.defectRate * 100))),
  )
  const maxPrs = $derived(
    Math.max(
      1,
      ...metrics.buckets.map((b) =>
        b.counters.prsMerged > 0 ? b.counters.prsMerged : (b.counters.custom.prsLinked ?? 0),
      ),
    ),
  )
  const maxLocHalf = $derived(
    Math.max(
      1,
      ...metrics.buckets.map((b) => Math.max(b.counters.linesAdded, b.counters.linesDeleted)),
    ),
  )
  const defectThreshY = $derived(scaleY(10, maxDefectPct))
  const locZeroY = M.t + PH / 2
  const locDomain = $derived(Math.max(1, maxLocHalf * 1.1))

  // Scatter plot geometry (tall & breathable)
  const SW = 760
  const SH = 290
  const SM = { t: 22, r: 28, b: 32, l: 54 }
  const SPW = SW - SM.l - SM.r
  const SPH = SH - SM.t - SM.b

  const scatterItems = $derived(children.filter((c) => !c.isOther))
  const scatterXMax = $derived(
    niceMax(
      Math.max(
        1,
        ...scatterItems.map((c) => (scatterPreset === 'spend_prs' ? c.costUsd : c.locChurn)),
      ),
    ),
  )
  const scatterYMax = $derived(
    niceMax(
      Math.max(
        scatterPreset === 'spend_prs' ? 2 : 10,
        ...scatterItems.map((c) =>
          scatterPreset === 'spend_prs' ? c.prsMerged : c.defectRate * 100,
        ),
      ),
    ),
  )
  const scatterMedX = $derived(
    median(scatterItems.map((c) => (scatterPreset === 'spend_prs' ? c.costUsd : c.locChurn))),
  )
  const scatterMedY = $derived(
    median(
      scatterItems.map((c) => (scatterPreset === 'spend_prs' ? c.prsMerged : c.defectRate * 100)),
    ),
  )
  const maxScatterLoc = $derived(Math.max(1, ...scatterItems.map((c) => c.locChurn)))
  const scatterMedPx = $derived(scatterX(scatterMedX))
  const scatterMedPy = $derived(scatterY(scatterMedY))

  function scatterX(val: number): number {
    return SM.l + (Math.max(0, val) / Math.max(1e-6, scatterXMax)) * SPW
  }
  function scatterY(val: number): number {
    return SM.t + SPH - (Math.max(0, val) / Math.max(1e-6, scatterYMax)) * SPH
  }
  function bubbleR(locChurn: number): number {
    return 6 + Math.sqrt(Math.max(0, locChurn) / maxScatterLoc) * 14
  }

  // Sorted breakdown rows
  const sortedChildren = $derived.by(() => {
    const list = [...children]
    const mul = sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      const av =
        sortCol === 'runs'
          ? a.runs
          : sortCol === 'spend'
            ? a.costUsd
            : sortCol === 'prs'
              ? a.prsMerged
              : sortCol === 'saved'
                ? a.laborSavedHours
                : sortCol === 'defect'
                  ? a.defectRate
                  : a.locChurn
      const bv =
        sortCol === 'runs'
          ? b.runs
          : sortCol === 'spend'
            ? b.costUsd
            : sortCol === 'prs'
              ? b.prsMerged
              : sortCol === 'saved'
                ? b.laborSavedHours
                : sortCol === 'defect'
                  ? b.defectRate
                  : b.locChurn
      return (av - bv) * mul
    })
    return list
  })

  function toggleSort(col: typeof sortCol) {
    if (sortCol === col) {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc'
    } else {
      sortCol = col
      sortDir = 'desc'
    }
  }

  function buildGranularityUrl(nextGranularity: 'week' | 'month' | 'year'): string {
    const basePath = workspaceKey
      ? `/${encodeURIComponent(owner)}/${encodeURIComponent(workspaceKey)}/metrics`
      : `/${encodeURIComponent(owner)}/metrics`
    const params = new URLSearchParams()
    if (repoFilter) params.set('repoFilter', repoFilter)
    params.set('granularity', nextGranularity)
    if (fromDate) params.set('from', fromDate)
    if (toDate) params.set('to', toDate)
    if (ownerType) params.set('ownerType', ownerType)
    if (executorType) params.set('executorType', executorType)
    if (mine) params.set('mine', 'true')
    if (harness) params.set('harness', harness)
    if (model) params.set('model', model)
    params.set('tab', 'analytics')
    if (effectiveSliceBy !== 'off') params.set('slice', effectiveSliceBy)
    return `${basePath}?${params.toString()}`
  }

  function buildAggregateCsvHref(): string {
    const params = new URLSearchParams()
    if (workspaceKey) params.set('workspaceKey', workspaceKey)
    if (repoFilter) params.set('repoFilter', repoFilter)
    if (ownerType) params.set('ownerType', ownerType)
    if (executorType) params.set('executorType', executorType)
    if (mine) params.set('mine', 'true')
    if (harness) params.set('harness', harness)
    if (model) params.set('model', model)
    params.set('granularity', metrics.granularity)
    if (fromDate) params.set('from', fromDate)
    if (toDate) params.set('to', toDate)
    params.set('format', 'csv')
    return `/api/metrics?${params.toString()}`
  }

  function childHref(child: ChildSeriesSummary): string | null {
    if (child.isOther || childGroupBy === 'flow' || child.key === 'unrecorded') return null
    const params = new URLSearchParams()
    params.set('granularity', metrics.granularity)
    if (fromDate) params.set('from', fromDate)
    if (toDate) params.set('to', toDate)
    const base = workspaceKey
      ? `/${encodeURIComponent(owner)}/${encodeURIComponent(workspaceKey)}/metrics`
      : `/${encodeURIComponent(owner)}/metrics`
    if (childGroupBy === 'ownership') {
      params.set('ownerType', child.key)
      return `${base}?${params.toString()}`
    }
    if (childGroupBy === 'harness') {
      if (ownerType) params.set('ownerType', ownerType)
      params.set('harness', child.key)
      return `${base}?${params.toString()}`
    }
    if (childGroupBy === 'model') {
      if (ownerType) params.set('ownerType', ownerType)
      params.set('model', child.key)
      return `${base}?${params.toString()}`
    }
    if (childGroupBy === 'workspace' && !workspaceKey) {
      return `/${encodeURIComponent(owner)}/${encodeURIComponent(child.key)}/metrics?${params.toString()}`
    }
    params.set('repoFilter', child.key)
    return `${base}?${params.toString()}`
  }

  function seriesOpacity(key: string): number {
    if (!hoveredSeries) return 0.9
    return hoveredSeries === key ? 1 : 0.16
  }

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }

  function deltaGlyph(delta: MetricDelta): string {
    if (delta.direction === 'up') return '↑'
    if (delta.direction === 'down') return '↓'
    return '·'
  }

  /** Build an SVG path for a stacked bar segment: crisp flat seams, rounded top corners only on the cap. */
  function stackedBarPath(x: number, y: number, w: number, h: number, isTop: boolean): string {
    const safeH = Math.max(1, h)
    if (!isTop) {
      return `M${x},${y} H${x + w} V${y + safeH} H${x} Z`
    }
    const r = Math.min(2.5, w / 2, safeH)
    return `M${x},${y + safeH} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + safeH} Z`
  }
</script>

<!-- 1. Analytics Secondary Toolbar (docked flush under topnav, icon-driven) -->
<div class={metricsStyles.secondaryToolbar}>
  <div class="flex flex-wrap items-center gap-2">
    {#if sliceSelectItems.length > 1}
      <Select
        items={sliceSelectItems}
        value={[effectiveSliceBy]}
        size="sm"
        onValueChange={(d) => {
          const v = d.value[0]
          if (
            v === 'off' ||
            v === 'workspace' ||
            v === 'repo' ||
            v === 'flow' ||
            v === 'ownership' ||
            v === 'harness' ||
            v === 'model'
          ) {
            sliceBy = v
            hoveredSeries = null
          }
        }}
        class="w-auto min-w-0"
      >
        <SelectTrigger
          aria-label="Slice charts by"
          title="Slice charts by dimension"
          class={metricsStyles.selectTrigger}
        >
          {#if effectiveSliceBy === 'workspace'}
            <Building2 class="size-3 text-muted-foreground" aria-hidden="true" />
          {:else if effectiveSliceBy === 'repo'}
            <FolderGit2 class="size-3 text-muted-foreground" aria-hidden="true" />
          {:else if effectiveSliceBy === 'flow'}
            <Workflow class="size-3 text-muted-foreground" aria-hidden="true" />
          {:else if effectiveSliceBy === 'ownership'}
            <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
          {:else if effectiveSliceBy === 'harness'}
            <Terminal class="size-3 text-muted-foreground" aria-hidden="true" />
          {:else if effectiveSliceBy === 'model'}
            <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
          {:else}
            <Layers class="size-3 text-muted-foreground" aria-hidden="true" />
          {/if}
          <span>{activeSliceLabel}</span>
          <SelectIndicator>
            <ChevronDown class="size-3 text-muted-foreground" aria-hidden="true" />
          </SelectIndicator>
        </SelectTrigger>
        <SelectContent class="min-w-36">
          {#each sliceSelectItems as item (item.value)}
            <SelectItem {item}>
              <span class="inline-flex items-center gap-1.5">
                {#if item.value === 'workspace'}
                  <Building2 class="size-3 text-muted-foreground" aria-hidden="true" />
                {:else if item.value === 'repo'}
                  <FolderGit2 class="size-3 text-muted-foreground" aria-hidden="true" />
                {:else if item.value === 'flow'}
                  <Workflow class="size-3 text-muted-foreground" aria-hidden="true" />
                {:else if item.value === 'ownership'}
                  <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
                {:else if item.value === 'harness'}
                  <Terminal class="size-3 text-muted-foreground" aria-hidden="true" />
                {:else if item.value === 'model'}
                  <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
                {:else}
                  <Layers class="size-3 text-muted-foreground" aria-hidden="true" />
                {/if}
                <SelectItemText>{item.label}</SelectItemText>
              </span>
              <SelectItemIndicator>
                <Check class="size-3" aria-hidden="true" />
              </SelectItemIndicator>
            </SelectItem>
          {/each}
        </SelectContent>
      </Select>
    {/if}
  </div>

  <div class="flex flex-wrap items-center gap-1.5">
    <MetricsFilterControls
      {owner}
      {workspaceKey}
      {repoFilter}
      tab="analytics"
      granularity={metrics.granularity}
      from={fromDate}
      to={toDate}
      orgCreatedAt={metrics.orgCreatedAt}
      {ownerType}
      {executorType}
      {mine}
      {harness}
      {model}
      availableHarnesses={metrics.availableHarnesses}
      availableModels={metrics.availableModels}
      slice={effectiveSliceBy}
    />
    <div class={metricsStyles.segmented} aria-label="Chart interval" title="Bucket interval">
      {#each [{ id: 'week', label: 'W', title: 'Weekly' }, { id: 'month', label: 'M', title: 'Monthly' }, { id: 'year', label: 'Y', title: 'Yearly' }] as const as g (g.id)}
        <button
          type="button"
          title={g.title}
          class={metrics.granularity === g.id
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => void goto(buildGranularityUrl(g.id))}
        >
          {g.label}
        </button>
      {/each}
    </div>
    <a
      href={buildAggregateCsvHref()}
      download
      aria-label="Export CSV"
      title="Export CSV"
      class={`${metricsStyles.exportLink} px-1.5`}
    >
      <Download class="size-3" aria-hidden="true" />
    </a>
  </div>
</div>

<!-- Scrollable Analytics Canvas -->
<div class={metricsStyles.scrollCanvas}>
  <div class={metricsStyles.page}>
    <!-- 2. Primary 2×3 Linear-Style Hero Chart Grid (KPIs embedded in headers) - -->
    <div class={metricsStyles.chartsGrid}>
      <!-- Card 1: Flows -->
      <div class={metricsStyles.chartCardPadded}>
        <div class={metricsStyles.chartHeroHeader}>
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center gap-2">
              <span class="inline-block size-2 rounded-[2px] bg-emerald-500"></span>
              <span class={metricsStyles.chartTitle}>Flows Succeeded</span>
              {#if flowsDelta}
                <span class={deltaClass(flowsDelta)}
                  >{deltaGlyph(flowsDelta)} {flowsDelta.label}</span
                >
              {/if}
            </div>
            <div class="flex items-baseline gap-2.5">
              <span class={metricsStyles.kpiValuePos}>{fmtInt(metrics.totals.succeeded)}</span>
              <span class={metricsStyles.kpiMeta}>
                {metrics.totals.runs > 0
                  ? `${((metrics.totals.succeeded / metrics.totals.runs) * 100).toFixed(1)}% of ${fmtInt(metrics.totals.runs)} runs`
                  : 'No runs'}
              </span>
            </div>
          </div>

          <span
            class={hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]
              ? metricsStyles.chartSub
              : metricsStyles.chartAnnotation}
          >
            {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
              {@const hb = metrics.buckets[hoveredBucketIdx]!}
              {fmtBucketLabel(hb.bucketStart, metrics.granularity)} · {hb.counters.succeeded} ok · {hb
                .counters.failed} fail
            {:else}
              per {metrics.granularity}
            {/if}
          </span>
        </div>

        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
          <defs>
            <linearGradient id="dl-area-flows-ok" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.18" />
              <stop offset="100%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0" />
            </linearGradient>
            <linearGradient id="dl-area-flows-fail" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0.2" />
              <stop offset="100%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0" />
            </linearGradient>
          </defs>

          <!-- Whisper baseline -->
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={M.t + PH}
            y2={M.t + PH}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
            shape-rendering="crispEdges"
          />

          {#if effectiveSeriesMode === 'children'}
            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const bx = bandX(idx, metrics.buckets.length)}
              {@const stacked = children.reduce(
                (acc, child) => {
                  const v = child.byBucket[bucket.bucketStart]?.runs ?? 0
                  const prevSum = acc.sum
                  acc.sum += v
                  acc.segs.push({ key: child.key, color: child.color, y0: prevSum, y1: acc.sum, v })
                  return acc
                },
                {
                  sum: 0,
                  segs: [] as Array<{
                    key: string
                    color: string
                    y0: number
                    y1: number
                    v: number
                  }>,
                },
              )}
              {@const nonZeroSegs = stacked.segs.filter((s) => s.v > 0)}
              {#each nonZeroSegs as seg, sIdx (seg.key)}
                {@const top = scaleY(seg.y1, maxFlows)}
                {@const bot = scaleY(seg.y0, maxFlows)}
                {@const isTop = sIdx === nonZeroSegs.length - 1}
                <path
                  d={stackedBarPath(bx.x, top, bx.w, Math.max(1, bot - top), isTop)}
                  fill={seg.color}
                  opacity={seriesOpacity(seg.key)}
                  role="img"
                  onmouseenter={() => {
                    hoveredSeries = seg.key
                    hoveredBucketIdx = idx
                  }}
                  onmouseleave={() => {
                    hoveredSeries = null
                    hoveredBucketIdx = null
                  }}
                />
              {/each}
              {#if shouldShowDateLabel(idx, metrics.buckets.length)}
                <text
                  x={bx.cx}
                  y={CH - 5}
                  text-anchor="middle"
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {:else if metrics.buckets.length > 0}
            {@const baseY = M.t + PH}
            {@const totalPts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: scaleY(b.counters.succeeded + b.counters.failed, maxFlows),
            }))}
            {@const failPts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: scaleY(b.counters.failed, maxFlows),
            }))}
            {@const hasAnyFail = metrics.buckets.some((b) => b.counters.failed > 0)}
            {@const lastPt = totalPts.at(-1)!}

            <path d={buildMonotoneAreaPath(totalPts, baseY)} fill="url(#dl-area-flows-ok)" />
            <path
              d={buildMonotoneLinePath(totalPts)}
              fill="none"
              stroke={SEMANTIC_COLORS.pos}
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />

            <!-- Linear-style slim vertical activity ticks along baseline -->
            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const pt = totalPts[idx]!}
              {@const tickH = Math.min(24, (bucket.counters.succeeded / maxFlows) * 24)}
              {#if tickH > 1}
                <rect
                  x={pt.x - 1.5}
                  y={baseY - tickH}
                  width="3"
                  height={tickH}
                  rx="1.5"
                  fill={SEMANTIC_COLORS.pos}
                  opacity="0.32"
                />
              {/if}
            {/each}

            {#if hasAnyFail}
              <path d={buildMonotoneAreaPath(failPts, baseY)} fill="url(#dl-area-flows-fail)" />
              <path
                d={buildMonotoneLinePath(failPts)}
                fill="none"
                stroke={SEMANTIC_COLORS.neg}
                stroke-width="1.25"
                stroke-linecap="round"
                opacity="0.8"
              />
            {/if}

            <!-- Endpoint dot (Linear-style) -->
            <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.pos} />

            {#if hoveredBucketIdx !== null && totalPts[hoveredBucketIdx]}
              {@const hp = totalPts[hoveredBucketIdx]!}
              <line
                x1={hp.x}
                x2={hp.x}
                y1={M.t}
                y2={baseY}
                stroke="currentColor"
                class="text-muted-foreground"
                stroke-width="1"
                stroke-dasharray="2 3"
                stroke-opacity="0.5"
              />
              <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.pos} opacity="0.2" />
              <circle
                cx={hp.x}
                cy={hp.y}
                r="3"
                fill={SEMANTIC_COLORS.pos}
                stroke="currentColor"
                class="text-card"
                stroke-width="1.5"
              />
            {/if}

            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const pt = totalPts[idx]!}
              {@const stepW = PW / Math.max(1, metrics.buckets.length)}
              <rect
                x={Math.max(M.l, pt.x - stepW / 2)}
                y={M.t}
                width={stepW}
                height={PH}
                fill="transparent"
                role="img"
                onmouseenter={() => (hoveredBucketIdx = idx)}
                onmouseleave={() => (hoveredBucketIdx = null)}
              />
              {#if shouldShowDateLabel(idx, metrics.buckets.length)}
                <text
                  x={pt.x}
                  y={CH - 5}
                  text-anchor={dateAnchor(idx, metrics.buckets.length)}
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {/if}
        </svg>
      </div>

      <!-- Card 2: PRs Merged -->
      <div class={metricsStyles.chartCardPadded}>
        <div class={metricsStyles.chartHeroHeader}>
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center gap-2">
              <span class="inline-block size-2 rounded-[2px] bg-violet-500"></span>
              <span class={metricsStyles.chartTitle}>PRs Merged</span>
              {#if prsDelta && hasForgePrData}
                <span class={deltaClass(prsDelta)}>{deltaGlyph(prsDelta)} {prsDelta.label}</span>
              {/if}
            </div>
            <div class="flex items-baseline gap-2.5">
              <span class={hasForgePrData ? metricsStyles.kpiValueAccent : metricsStyles.kpiValue}>
                {hasForgePrData ? fmtInt(metrics.totals.prsMerged) : '—'}
              </span>
              <span class={metricsStyles.kpiMeta}>
                {hasForgePrData
                  ? `${(metrics.autorunRate * 100).toFixed(0)}% autorun · ${metrics.avgReviewCycles.toFixed(1)} rev cycles`
                  : 'No merged PR data'}
              </span>
            </div>
          </div>

          <span
            class={hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]
              ? metricsStyles.chartSub
              : metricsStyles.chartAnnotation}
          >
            {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
              {@const hb = metrics.buckets[hoveredBucketIdx]!}
              {fmtBucketLabel(hb.bucketStart, metrics.granularity)} · {hb.counters.prsMerged} merged ({hb
                .counters.prsAutorun} auto)
            {:else}
              per {metrics.granularity}
            {/if}
          </span>
        </div>

        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
          <defs>
            <linearGradient id="dl-area-prs" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={SEMANTIC_COLORS.violet} stop-opacity="0.18" />
              <stop offset="100%" stop-color={SEMANTIC_COLORS.violet} stop-opacity="0" />
            </linearGradient>
          </defs>

          <line
            x1={M.l}
            x2={CW - M.r}
            y1={M.t + PH}
            y2={M.t + PH}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
            shape-rendering="crispEdges"
          />

          {#if effectiveSeriesMode === 'children'}
            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const bx = bandX(idx, metrics.buckets.length)}
              {@const stacked = children.reduce(
                (acc, child) => {
                  const v = child.byBucket[bucket.bucketStart]?.prsMerged ?? 0
                  const prevSum = acc.sum
                  acc.sum += v
                  acc.segs.push({ key: child.key, color: child.color, y0: prevSum, y1: acc.sum, v })
                  return acc
                },
                {
                  sum: 0,
                  segs: [] as Array<{
                    key: string
                    color: string
                    y0: number
                    y1: number
                    v: number
                  }>,
                },
              )}
              {@const nonZeroSegs = stacked.segs.filter((s) => s.v > 0)}
              {#each nonZeroSegs as seg, sIdx (seg.key)}
                {@const top = scaleY(seg.y1, maxPrs)}
                {@const bot = scaleY(seg.y0, maxPrs)}
                {@const isTop = sIdx === nonZeroSegs.length - 1}
                <path
                  d={stackedBarPath(bx.x, top, bx.w, Math.max(1, bot - top), isTop)}
                  fill={seg.color}
                  opacity={seriesOpacity(seg.key)}
                  role="img"
                  onmouseenter={() => {
                    hoveredSeries = seg.key
                    hoveredBucketIdx = idx
                  }}
                  onmouseleave={() => {
                    hoveredSeries = null
                    hoveredBucketIdx = null
                  }}
                />
              {/each}
              {#if shouldShowDateLabel(idx, metrics.buckets.length)}
                <text
                  x={bx.cx}
                  y={CH - 5}
                  text-anchor="middle"
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {:else if metrics.buckets.length > 0}
            {@const baseY = M.t + PH}
            {@const autoPts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: scaleY(b.counters.prsAutorun, maxPrs),
            }))}
            {@const totalPrPts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: scaleY(b.counters.prsMerged, maxPrs),
            }))}
            {@const hasManual = metrics.buckets.some(
              (b) => b.counters.prsMerged > b.counters.prsAutorun,
            )}
            {@const lastPt = autoPts.at(-1)!}

            <path d={buildMonotoneAreaPath(autoPts, baseY)} fill="url(#dl-area-prs)" />
            <path
              d={buildMonotoneLinePath(autoPts)}
              fill="none"
              stroke={SEMANTIC_COLORS.violet}
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            {#if hasManual}
              <path
                d={buildMonotoneLinePath(totalPrPts)}
                fill="none"
                stroke={SEMANTIC_COLORS.muted}
                stroke-width="1.25"
                stroke-dasharray="3 3"
                stroke-linecap="round"
              />
            {/if}

            <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.violet} />

            {#if hoveredBucketIdx !== null && autoPts[hoveredBucketIdx]}
              {@const hp = autoPts[hoveredBucketIdx]!}
              <line
                x1={hp.x}
                x2={hp.x}
                y1={M.t}
                y2={baseY}
                stroke="currentColor"
                class="text-muted-foreground"
                stroke-width="1"
                stroke-dasharray="2 3"
                stroke-opacity="0.5"
              />
              <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.violet} opacity="0.2" />
              <circle
                cx={hp.x}
                cy={hp.y}
                r="3"
                fill={SEMANTIC_COLORS.violet}
                stroke="currentColor"
                class="text-card"
                stroke-width="1.5"
              />
            {/if}

            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const pt = autoPts[idx]!}
              {@const stepW = PW / Math.max(1, metrics.buckets.length)}
              <rect
                x={Math.max(M.l, pt.x - stepW / 2)}
                y={M.t}
                width={stepW}
                height={PH}
                fill="transparent"
                role="img"
                onmouseenter={() => (hoveredBucketIdx = idx)}
                onmouseleave={() => (hoveredBucketIdx = null)}
              />
              {#if shouldShowDateLabel(idx, metrics.buckets.length)}
                <text
                  x={pt.x}
                  y={CH - 5}
                  text-anchor={dateAnchor(idx, metrics.buckets.length)}
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {/if}
        </svg>
      </div>

      <!-- Card 3: Spend / Tokens -->
      <div class={metricsStyles.chartCardPadded}>
        <div class={metricsStyles.chartHeroHeader}>
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center gap-2">
              <span class="inline-block size-2 rounded-[2px] bg-sky-500"></span>
              <span class={metricsStyles.chartTitle}>Total Spend</span>
              {#if spendDelta && hasUsage}
                <span class={deltaClass(spendDelta)}
                  >{deltaGlyph(spendDelta)} {spendDelta.label}</span
                >
              {/if}
            </div>
            <div class="flex items-baseline gap-2.5">
              <span class={hasUsage ? metricsStyles.kpiValueSky : metricsStyles.kpiValue}>
                {hasUsage ? fmtCurrency(totalSpendUsd) : '—'}
              </span>
              <span class={metricsStyles.kpiMeta}>
                {hasUsage ? `${fmtCompact(totalTokens)} tokens` : 'No usage captured'}
              </span>
            </div>
          </div>

          <div class="flex items-center gap-2">
            {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
              {@const hb = metrics.buckets[hoveredBucketIdx]!}
              <span class={metricsStyles.chartSub}>
                {fmtBucketLabel(hb.bucketStart, metrics.granularity)} ·
                {costUnit === 'usd'
                  ? fmtCurrency(hb.counters.costUsdMicros / 1_000_000)
                  : fmtCompact(
                      hb.counters.tokensInput + hb.counters.tokensOutput + hb.counters.tokensCached,
                    )}
              </span>
            {/if}
            <div class={metricsStyles.segmented}>
              <button
                type="button"
                class={costUnit === 'usd'
                  ? metricsStyles.segmentedItemActive
                  : metricsStyles.segmentedItem}
                onclick={() => (costUnit = 'usd')}
              >
                $
              </button>
              <button
                type="button"
                class={costUnit === 'tokens'
                  ? metricsStyles.segmentedItemActive
                  : metricsStyles.segmentedItem}
                onclick={() => (costUnit = 'tokens')}
              >
                Tok
              </button>
            </div>
          </div>
        </div>

        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
          <defs>
            <linearGradient id="dl-area-spend" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={SEMANTIC_COLORS.sky} stop-opacity="0.18" />
              <stop offset="100%" stop-color={SEMANTIC_COLORS.sky} stop-opacity="0" />
            </linearGradient>
          </defs>

          <line
            x1={M.l}
            x2={CW - M.r}
            y1={M.t + PH}
            y2={M.t + PH}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
            shape-rendering="crispEdges"
          />

          {#if effectiveSeriesMode === 'children'}
            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const bx = bandX(idx, metrics.buckets.length)}
              {@const stacked = children.reduce(
                (acc, child) => {
                  const cb = child.byBucket[bucket.bucketStart]
                  const v = cb ? (costUnit === 'usd' ? cb.costUsd : cb.tokens) : 0
                  const prevSum = acc.sum
                  acc.sum += v
                  acc.segs.push({ key: child.key, color: child.color, y0: prevSum, y1: acc.sum, v })
                  return acc
                },
                {
                  sum: 0,
                  segs: [] as Array<{
                    key: string
                    color: string
                    y0: number
                    y1: number
                    v: number
                  }>,
                },
              )}
              {@const nonZeroSegs = stacked.segs.filter((s) => s.v > 0)}
              {#each nonZeroSegs as seg, sIdx (seg.key)}
                {@const top = scaleY(seg.y1, maxCost)}
                {@const bot = scaleY(seg.y0, maxCost)}
                {@const isTop = sIdx === nonZeroSegs.length - 1}
                <path
                  d={stackedBarPath(bx.x, top, bx.w, Math.max(1, bot - top), isTop)}
                  fill={seg.color}
                  opacity={seriesOpacity(seg.key)}
                  role="img"
                  onmouseenter={() => {
                    hoveredSeries = seg.key
                    hoveredBucketIdx = idx
                  }}
                  onmouseleave={() => {
                    hoveredSeries = null
                    hoveredBucketIdx = null
                  }}
                />
              {/each}
              {#if shouldShowDateLabel(idx, metrics.buckets.length)}
                <text
                  x={bx.cx}
                  y={CH - 5}
                  text-anchor="middle"
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {:else if metrics.buckets.length > 0}
            {@const baseY = M.t + PH}
            {@const pts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: scaleY(
                costUnit === 'usd'
                  ? b.counters.costUsdMicros / 1_000_000
                  : b.counters.tokensInput + b.counters.tokensOutput + b.counters.tokensCached,
                maxCost,
              ),
              b,
              i,
            }))}
            {@const lastPt = pts.at(-1)!}

            <path d={buildMonotoneAreaPath(pts, baseY)} fill="url(#dl-area-spend)" />
            <path
              d={buildMonotoneLinePath(pts)}
              fill="none"
              stroke={SEMANTIC_COLORS.sky}
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.sky} />

            {#if hoveredBucketIdx !== null && pts[hoveredBucketIdx]}
              {@const hp = pts[hoveredBucketIdx]!}
              <line
                x1={hp.x}
                x2={hp.x}
                y1={M.t}
                y2={baseY}
                stroke="currentColor"
                class="text-muted-foreground"
                stroke-width="1"
                stroke-dasharray="2 3"
                stroke-opacity="0.5"
              />
              <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.sky} opacity="0.2" />
              <circle
                cx={hp.x}
                cy={hp.y}
                r="3"
                fill={SEMANTIC_COLORS.sky}
                stroke="currentColor"
                class="text-card"
                stroke-width="1.5"
              />
            {/if}

            {#each pts as p (p.b.bucketStart)}
              {@const stepW = PW / Math.max(1, metrics.buckets.length)}
              <rect
                x={Math.max(M.l, p.x - stepW / 2)}
                y={M.t}
                width={stepW}
                height={PH}
                fill="transparent"
                role="img"
                onmouseenter={() => (hoveredBucketIdx = p.i)}
                onmouseleave={() => (hoveredBucketIdx = null)}
              />
              {#if shouldShowDateLabel(p.i, metrics.buckets.length)}
                <text
                  x={p.x}
                  y={CH - 5}
                  text-anchor={dateAnchor(p.i, metrics.buckets.length)}
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(p.b.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {/if}
        </svg>
      </div>

      <!-- Card 4: Labor Saved -->
      <div class={metricsStyles.chartCardPadded}>
        <div class={metricsStyles.chartHeroHeader}>
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center gap-2">
              <span class="inline-block size-2 rounded-[2px] bg-emerald-500"></span>
              <span class={metricsStyles.chartTitle}>Labor Saved</span>
              {#if laborDelta}
                <span class={deltaClass(laborDelta)}
                  >{deltaGlyph(laborDelta)} {laborDelta.label}</span
                >
              {/if}
              <button
                type="button"
                aria-label="Labor saved formula"
                class="cursor-pointer text-muted-foreground hover:text-foreground"
                onclick={() => (showFormula = !showFormula)}
              >
                <Info class="size-3" />
              </button>
            </div>
            <div class="flex items-baseline gap-2.5">
              <span class={metricsStyles.kpiValuePos}>{metrics.laborSaved.hours}h</span>
              <span class={metricsStyles.kpiMeta}>
                ~{fmtCurrency(metrics.laborSaved.usd)} at ${metrics.laborSaved.formula
                  .hourlyRateUsd}/hr
              </span>
            </div>
          </div>

          <div class="flex items-center gap-2">
            {#if hoveredBucketIdx !== null && bucketLaborSeries[hoveredBucketIdx] && metrics.buckets[hoveredBucketIdx]}
              {@const hl = bucketLaborSeries[hoveredBucketIdx]!}
              {@const hb = metrics.buckets[hoveredBucketIdx]!}
              <span class={metricsStyles.chartSub}>
                {fmtBucketLabel(hb.bucketStart, metrics.granularity)} ·
                {laborUnit === 'hours' ? `${hl.hours}h` : fmtCurrency(hl.usd)}
              </span>
            {/if}
            <div class={metricsStyles.segmented}>
              <button
                type="button"
                class={laborUnit === 'hours'
                  ? metricsStyles.segmentedItemActive
                  : metricsStyles.segmentedItem}
                onclick={() => (laborUnit = 'hours')}
              >
                Hrs
              </button>
              <button
                type="button"
                class={laborUnit === 'usd'
                  ? metricsStyles.segmentedItemActive
                  : metricsStyles.segmentedItem}
                onclick={() => (laborUnit = 'usd')}
              >
                $
              </button>
            </div>
          </div>
        </div>

        {#if showFormula}
          <p
            class="rounded-md bg-muted/30 px-2.5 py-1.5 font-mono text-[10px] text-muted-foreground"
          >
            Succeeded flows × baseline minutes ({JSON.stringify(
              metrics.laborSaved.formula.flowMinutes,
            )}) + autorun LOC × {metrics.laborSaved.formula.minutesPer100Loc} min / 100 LOC at $
            {metrics.laborSaved.formula.hourlyRateUsd}/hr.
          </p>
        {/if}

        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
          <defs>
            <linearGradient id="dl-area-labor" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.16" />
              <stop offset="100%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0" />
            </linearGradient>
          </defs>

          <line
            x1={M.l}
            x2={CW - M.r}
            y1={M.t + PH}
            y2={M.t + PH}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
            shape-rendering="crispEdges"
          />

          {#if bucketCumulativeLabor.length > 0}
            {@const baseY = M.t + PH}
            {@const cumPts = bucketCumulativeLabor.map((c, idx) => ({
              x: pointX(idx, metrics.buckets.length),
              y: scaleY(laborUnit === 'hours' ? c.hours : c.usd, maxLaborCum),
            }))}
            {@const lastPt = cumPts.at(-1)!}

            <path d={buildMonotoneAreaPath(cumPts, baseY)} fill="url(#dl-area-labor)" />

            <!-- Slim Linear-style period bars underneath cumulative curve -->
            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const cx = cumPts[idx]!.x}
              {@const val =
                laborUnit === 'hours'
                  ? (bucketLaborSeries[idx]?.hours ?? 0)
                  : (bucketLaborSeries[idx]?.usd ?? 0)}
              {@const top = scaleY(val, maxLaborCum)}
              <rect
                x={cx - 3}
                y={top}
                width="6"
                height={Math.max(2, baseY - top)}
                fill={SEMANTIC_COLORS.pos}
                opacity="0.28"
                rx="3"
              />
            {/each}

            <path
              d={buildMonotoneLinePath(cumPts)}
              fill="none"
              stroke={SEMANTIC_COLORS.pos}
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.pos} />

            {#if hoveredBucketIdx !== null && cumPts[hoveredBucketIdx]}
              {@const hp = cumPts[hoveredBucketIdx]!}
              <line
                x1={hp.x}
                x2={hp.x}
                y1={M.t}
                y2={baseY}
                stroke="currentColor"
                class="text-muted-foreground"
                stroke-width="1"
                stroke-dasharray="2 3"
                stroke-opacity="0.5"
              />
              <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.pos} opacity="0.2" />
              <circle
                cx={hp.x}
                cy={hp.y}
                r="3"
                fill={SEMANTIC_COLORS.pos}
                stroke="currentColor"
                class="text-card"
                stroke-width="1.5"
              />
            {/if}

            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const pt = cumPts[idx]!}
              {@const stepW = PW / Math.max(1, metrics.buckets.length)}
              <rect
                x={Math.max(M.l, pt.x - stepW / 2)}
                y={M.t}
                width={stepW}
                height={PH}
                fill="transparent"
                role="img"
                onmouseenter={() => (hoveredBucketIdx = idx)}
                onmouseleave={() => (hoveredBucketIdx = null)}
              />
              {#if shouldShowDateLabel(idx, metrics.buckets.length)}
                <text
                  x={pt.x}
                  y={CH - 5}
                  text-anchor={dateAnchor(idx, metrics.buckets.length)}
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {/if}
        </svg>
      </div>

      <!-- Card 5: LOC Changed (Mirrored diverging curve + Git-diff hero header) -->
      <div class={metricsStyles.chartCardPadded}>
        <div class={metricsStyles.chartHeroHeader}>
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center gap-2">
              <span class={metricsStyles.chartTitle}>LOC Changed</span>
              {#if hasForgePrData}
                <span class={metricsStyles.diffBlocks} aria-label="Git diff ratio">
                  {#each Array(totalDiffBlocks.green) as _, i (`g-${i}`)}
                    <span class={metricsStyles.diffBlockAdd}></span>
                  {/each}
                  {#each Array(totalDiffBlocks.red) as _, i (`r-${i}`)}
                    <span class={metricsStyles.diffBlockDel}></span>
                  {/each}
                  {#each Array(totalDiffBlocks.muted) as _, i (`m-${i}`)}
                    <span class={metricsStyles.diffBlockMuted}></span>
                  {/each}
                </span>
              {/if}
            </div>
            <div class="flex flex-wrap items-baseline gap-2.5">
              {#if hasForgePrData}
                <span class="font-mono text-lg font-semibold leading-none tabular-nums">
                  <span class={metricsStyles.diffAdd}>+{fmtInt(metrics.totals.linesAdded)}</span>
                  {' '}
                  <span class={metricsStyles.diffDel}>-{fmtInt(metrics.totals.linesDeleted)}</span>
                </span>
                <span class={metricsStyles.kpiMeta}>
                  Net {metrics.totals.linesAdded - metrics.totals.linesDeleted >= 0 ? '+' : ''}
                  {fmtInt(metrics.totals.linesAdded - metrics.totals.linesDeleted)} lines
                </span>
              {:else}
                <span class={metricsStyles.kpiValue}>—</span>
                <span class={metricsStyles.kpiMeta}>No PR diff stats</span>
              {/if}
            </div>
          </div>

          <span
            class={hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]
              ? metricsStyles.chartSub
              : metricsStyles.chartAnnotation}
          >
            {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
              {@const hb = metrics.buckets[hoveredBucketIdx]!}
              {fmtBucketLabel(hb.bucketStart, metrics.granularity)} ·
              <span class={metricsStyles.diffAdd}>+{fmtCompact(hb.counters.linesAdded)}</span>
              /
              <span class={metricsStyles.diffDel}>-{fmtCompact(hb.counters.linesDeleted)}</span>
            {:else}
              +added / -deleted
            {/if}
          </span>
        </div>

        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
          <defs>
            <linearGradient id="dl-area-loc-add" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.2" />
              <stop offset="100%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.01" />
            </linearGradient>
            <linearGradient id="dl-area-loc-del" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0.01" />
              <stop offset="100%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0.2" />
            </linearGradient>
          </defs>

          <!-- Clean center zero spine -->
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={locZeroY}
            y2={locZeroY}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.55"
            shape-rendering="crispEdges"
          />

          {#if metrics.buckets.length > 0}
            {@const addPts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: locZeroY - (b.counters.linesAdded / locDomain) * (PH / 2),
            }))}
            {@const delPts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: locZeroY + (b.counters.linesDeleted / locDomain) * (PH / 2),
            }))}
            {@const netPts = metrics.buckets.map((b, i) => ({
              x: pointX(i, metrics.buckets.length),
              y:
                locZeroY -
                ((b.counters.linesAdded - b.counters.linesDeleted) / locDomain) * (PH / 2),
            }))}
            {@const lastAdd = addPts.at(-1)!}
            {@const lastDel = delPts.at(-1)!}

            <path d={buildMonotoneAreaPath(addPts, locZeroY)} fill="url(#dl-area-loc-add)" />
            <path
              d={buildMonotoneLinePath(addPts)}
              fill="none"
              stroke={SEMANTIC_COLORS.pos}
              stroke-width="1.5"
              stroke-linecap="round"
            />
            <path d={buildMonotoneAreaPath(delPts, locZeroY)} fill="url(#dl-area-loc-del)" />
            <path
              d={buildMonotoneLinePath(delPts)}
              fill="none"
              stroke={SEMANTIC_COLORS.neg}
              stroke-width="1.5"
              stroke-linecap="round"
            />
            <path
              d={buildMonotoneLinePath(netPts)}
              fill="none"
              stroke="currentColor"
              class="text-foreground"
              stroke-opacity="0.4"
              stroke-width="1"
              stroke-dasharray="3 3"
            />

            <circle cx={lastAdd.x} cy={lastAdd.y} r="2.75" fill={SEMANTIC_COLORS.pos} />
            <circle cx={lastDel.x} cy={lastDel.y} r="2.75" fill={SEMANTIC_COLORS.neg} />

            {#if hoveredBucketIdx !== null && addPts[hoveredBucketIdx] && delPts[hoveredBucketIdx]}
              {@const ha = addPts[hoveredBucketIdx]!}
              {@const hd = delPts[hoveredBucketIdx]!}
              <line
                x1={ha.x}
                x2={ha.x}
                y1={M.t}
                y2={M.t + PH}
                stroke="currentColor"
                class="text-muted-foreground"
                stroke-width="1"
                stroke-dasharray="2 3"
                stroke-opacity="0.5"
              />
              <circle cx={ha.x} cy={ha.y} r="6" fill={SEMANTIC_COLORS.pos} opacity="0.2" />
              <circle
                cx={ha.x}
                cy={ha.y}
                r="3"
                fill={SEMANTIC_COLORS.pos}
                stroke="currentColor"
                class="text-card"
                stroke-width="1.4"
              />
              <circle cx={hd.x} cy={hd.y} r="6" fill={SEMANTIC_COLORS.neg} opacity="0.2" />
              <circle
                cx={hd.x}
                cy={hd.y}
                r="3"
                fill={SEMANTIC_COLORS.neg}
                stroke="currentColor"
                class="text-card"
                stroke-width="1.4"
              />
            {/if}

            {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
              {@const pt = addPts[idx]!}
              {@const stepW = PW / Math.max(1, metrics.buckets.length)}
              <rect
                x={Math.max(M.l, pt.x - stepW / 2)}
                y={M.t}
                width={stepW}
                height={PH}
                fill="transparent"
                role="img"
                onmouseenter={() => (hoveredBucketIdx = idx)}
                onmouseleave={() => (hoveredBucketIdx = null)}
              />
              {#if shouldShowDateLabel(idx, metrics.buckets.length)}
                <text
                  x={pt.x}
                  y={CH - 5}
                  text-anchor={dateAnchor(idx, metrics.buckets.length)}
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {/if}
        </svg>
      </div>

      <!-- Card 6: Defect Rate (Linear diagonal red hatch >10% zone + crisp line) -->
      <div class={metricsStyles.chartCardPadded}>
        <div class={metricsStyles.chartHeroHeader}>
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center gap-2">
              <span class="inline-block size-2 rounded-[2px] bg-rose-500"></span>
              <span class={metricsStyles.chartTitle}>Defect Rate</span>
              {#if defectDelta && hasBugData}
                <span class={deltaClass(defectDelta)}
                  >{deltaGlyph(defectDelta)} {defectDelta.label}</span
                >
              {/if}
            </div>
            <div class="flex items-baseline gap-2.5">
              <span
                class={hasBugData
                  ? metrics.defectRate > 0.1
                    ? metricsStyles.kpiValueNeg
                    : metrics.defectRate > 0.05
                      ? metricsStyles.kpiValueWarn
                      : metricsStyles.kpiValuePos
                  : metricsStyles.kpiValue}
              >
                {hasBugData ? `${(metrics.defectRate * 100).toFixed(1)}%` : '—'}
              </span>
              <span class={metricsStyles.kpiMeta}>
                {hasBugData
                  ? `${metrics.totals.bugsTracked} bugs · ${metrics.totals.defectsCaused} attributed`
                  : 'No tracked bugs'}
              </span>
            </div>
          </div>

          <span
            class={hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]
              ? metricsStyles.chartSub
              : metricsStyles.chartAnnotation}
          >
            {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
              {@const hb = metrics.buckets[hoveredBucketIdx]!}
              {fmtBucketLabel(hb.bucketStart, metrics.granularity)} · {(
                bucketDefectRates[hoveredBucketIdx] ?? 0
              ).toFixed(1)}% ({hb.counters.defectsCaused} attr)
            {:else}
              10% target band
            {/if}
          </span>
        </div>

        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
          <defs>
            <pattern id="dl-defect-hatch" patternUnits="userSpaceOnUse" width="6" height="6">
              <path
                d="M0,6 L6,0"
                stroke={SEMANTIC_COLORS.neg}
                stroke-width="0.6"
                stroke-opacity="0.28"
              />
            </pattern>
          </defs>

          <!-- Linear-style diagonal hatch above 10% threshold -->
          <rect
            x={M.l}
            y={M.t}
            width={PW}
            height={Math.max(0, defectThreshY - M.t)}
            fill="url(#dl-defect-hatch)"
          />
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={defectThreshY}
            y2={defectThreshY}
            stroke={SEMANTIC_COLORS.warn}
            stroke-dasharray="3 3"
            stroke-opacity="0.55"
          />
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={M.t + PH}
            y2={M.t + PH}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
            shape-rendering="crispEdges"
          />

          <!-- Multi-line child series when sliced -->
          {#if effectiveSeriesMode === 'children'}
            {#each children as child (child.key)}
              {@const childD = metrics.buckets
                .map((b, i) => {
                  const cb = child.byBucket[b.bucketStart]
                  const rate =
                    cb && cb.prsMerged > 0
                      ? Math.min(100, (cb.defectsCaused / cb.prsMerged) * 100)
                      : 0
                  return `${i === 0 ? 'M' : 'L'}${pointX(i, metrics.buckets.length)},${scaleY(rate, maxDefectPct)}`
                })
                .join(' ')}
              <path
                d={childD}
                fill="none"
                stroke={child.color}
                stroke-width={hoveredSeries === child.key ? 1.8 : 1.15}
                opacity={hoveredSeries ? (hoveredSeries === child.key ? 1 : 0.14) : 0.6}
                role="img"
                onmouseenter={() => (hoveredSeries = child.key)}
                onmouseleave={() => (hoveredSeries = null)}
              />
            {/each}
          {/if}

          <!-- Aggregate defect rate crisp polyline -->
          {#if metrics.buckets.length > 0}
            {@const baseY = M.t + PH}
            {@const aggPts = bucketDefectRates.map((rate, i) => ({
              x: pointX(i, metrics.buckets.length),
              y: scaleY(rate, maxDefectPct),
            }))}
            {@const aggD = aggPts
              .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
              .join(' ')}
            {@const lastPt = aggPts.at(-1)!}

            <path
              d={aggD}
              fill="none"
              stroke={SEMANTIC_COLORS.neg}
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.neg} />

            {#if hoveredBucketIdx !== null && aggPts[hoveredBucketIdx]}
              {@const hp = aggPts[hoveredBucketIdx]!}
              <line
                x1={hp.x}
                x2={hp.x}
                y1={M.t}
                y2={baseY}
                stroke="currentColor"
                class="text-muted-foreground"
                stroke-width="1"
                stroke-dasharray="2 3"
                stroke-opacity="0.5"
              />
              <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.neg} opacity="0.2" />
              <circle
                cx={hp.x}
                cy={hp.y}
                r="3"
                fill={SEMANTIC_COLORS.neg}
                stroke="currentColor"
                class="text-card"
                stroke-width="1.5"
              />
            {/if}

            {#each metrics.buckets as bucket, i (bucket.bucketStart)}
              {@const pt = aggPts[i]!}
              {@const stepW = PW / Math.max(1, metrics.buckets.length)}
              {#if bucket.counters.bugsTracked > 0}
                <rect
                  x={pt.x - 1.5}
                  y={baseY - Math.min(20, 4 + bucket.counters.bugsTracked * 3.5)}
                  width="3"
                  height={Math.min(20, 4 + bucket.counters.bugsTracked * 3.5)}
                  rx="1.5"
                  fill={SEMANTIC_COLORS.warn}
                  opacity="0.55"
                />
              {/if}
              <rect
                x={Math.max(M.l, pt.x - stepW / 2)}
                y={M.t}
                width={stepW}
                height={PH}
                fill="transparent"
                role="img"
                onmouseenter={() => (hoveredBucketIdx = i)}
                onmouseleave={() => (hoveredBucketIdx = null)}
              />
              {#if shouldShowDateLabel(i, metrics.buckets.length)}
                <text
                  x={pt.x}
                  y={CH - 5}
                  text-anchor={dateAnchor(i, metrics.buckets.length)}
                  class="fill-muted-foreground/75 font-mono text-[10px]"
                >
                  {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
                </text>
              {/if}
            {/each}
          {/if}
        </svg>
      </div>
    </div>

    <!-- 3. Work-Item Spend, Outliers, ROI & Churn Graphs (slice-aware) --------- -->
    <WorkItemsCharts
      summary={workItemsSummary}
      sliceBy={effectiveSliceBy}
      {hoveredSeries}
      onHoverSeries={(key) => (hoveredSeries = key)}
      onSelectItem={(item) => (selectedWorkItem = item)}
    />

    <!-- 4. Parent View: Efficiency Quadrant Scatter ---------------------------- -->
    {#if hasMultipleChildren}
      <div class={metricsStyles.chartCardPadded}>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2.5">
            <span class="text-xs font-semibold text-foreground">
              {childGroupLabel} Efficiency Quadrant
            </span>
            <span class="font-mono text-[10px] text-muted-foreground">
              Size = LOC churn · red ring = defect &gt; 10% · click dot to drill down
            </span>
          </div>
          <div class={metricsStyles.segmented}>
            <button
              type="button"
              class={scatterPreset === 'spend_prs'
                ? metricsStyles.segmentedItemActive
                : metricsStyles.segmentedItem}
              onclick={() => (scatterPreset = 'spend_prs')}
            >
              Spend × PRs
            </button>
            <button
              type="button"
              class={scatterPreset === 'loc_defect'
                ? metricsStyles.segmentedItemActive
                : metricsStyles.segmentedItem}
              onclick={() => (scatterPreset = 'loc_defect')}
            >
              LOC × Defect %
            </button>
          </div>
        </div>

        <svg viewBox={`0 0 ${SW} ${SH}`} class="h-72 w-full">
          {#if scatterPreset === 'spend_prs'}
            <rect
              x={SM.l}
              y={SM.t}
              width={Math.max(0, scatterMedPx - SM.l)}
              height={Math.max(0, scatterMedPy - SM.t)}
              fill={SEMANTIC_COLORS.pos}
              fill-opacity="0.045"
            />
            <rect
              x={scatterMedPx}
              y={scatterMedPy}
              width={Math.max(0, SW - SM.r - scatterMedPx)}
              height={Math.max(0, SH - SM.b - scatterMedPy)}
              fill={SEMANTIC_COLORS.neg}
              fill-opacity="0.045"
            />
            <text
              x={SM.l + 8}
              y={SM.t + 14}
              class="fill-emerald-600/80 font-mono text-[9px] dark:fill-emerald-400/80"
            >
              High output · Low spend
            </text>
            <text
              x={SW - SM.r - 8}
              y={SH - SM.b - 8}
              text-anchor="end"
              class="fill-rose-600/80 font-mono text-[9px] dark:fill-rose-400/80"
            >
              Costly · Low output
            </text>
          {:else}
            <rect
              x={SM.l}
              y={scatterMedPy}
              width={Math.max(0, SW - SM.r - SM.l)}
              height={Math.max(0, SH - SM.b - scatterMedPy)}
              fill={SEMANTIC_COLORS.pos}
              fill-opacity="0.035"
            />
            <text
              x={SW - SM.r - 8}
              y={SH - SM.b - 8}
              text-anchor="end"
              class="fill-emerald-600/80 font-mono text-[9px] dark:fill-emerald-400/80"
            >
              High volume · Low defects
            </text>
            <text
              x={SW - SM.r - 8}
              y={SM.t + 14}
              text-anchor="end"
              class="fill-rose-600/80 font-mono text-[9px] dark:fill-rose-400/80"
            >
              High churn · High defects
            </text>
          {/if}

          <!-- Median crosshairs -->
          <line
            x1={scatterMedPx}
            x2={scatterMedPx}
            y1={SM.t}
            y2={SH - SM.b}
            stroke="currentColor"
            class="text-muted-foreground"
            stroke-dasharray="3 4"
            stroke-opacity="0.4"
          />
          <line
            x1={SM.l}
            x2={SW - SM.r}
            y1={scatterMedPy}
            y2={scatterMedPy}
            stroke="currentColor"
            class="text-muted-foreground"
            stroke-dasharray="3 4"
            stroke-opacity="0.4"
          />

          <!-- Clean axis baseline -->
          <line
            x1={SM.l}
            x2={SW - SM.r}
            y1={SH - SM.b}
            y2={SH - SM.b}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
          />

          <!-- Sparse min/max axis labels -->
          <text x={SM.l} y={SH - 8} class="fill-muted-foreground/75 font-mono text-[9px]">
            {scatterPreset === 'spend_prs' ? '$0' : '0 LOC'}
          </text>
          <text
            x={SW - SM.r}
            y={SH - 8}
            text-anchor="end"
            class="fill-muted-foreground/75 font-mono text-[9px]"
          >
            {scatterPreset === 'spend_prs'
              ? fmtCurrency(scatterXMax)
              : `${fmtCompact(scatterXMax)} LOC`}
          </text>
          <text
            x={SM.l - 6}
            y={SM.t + 6}
            text-anchor="end"
            class="fill-muted-foreground/75 font-mono text-[9px]"
          >
            {scatterPreset === 'spend_prs'
              ? `${Math.round(scatterYMax)} PRs`
              : `${Math.round(scatterYMax)}%`}
          </text>

          <!-- Bubbles -->
          {#each scatterItems as item (item.key)}
            {@const cx = scatterX(scatterPreset === 'spend_prs' ? item.costUsd : item.locChurn)}
            {@const cy = scatterY(
              scatterPreset === 'spend_prs' ? item.prsMerged : item.defectRate * 100,
            )}
            {@const r = bubbleR(item.locChurn)}
            {@const isActive = !hoveredSeries || hoveredSeries === item.key}
            <g
              class="cursor-pointer"
              opacity={isActive ? 1 : 0.2}
              role="button"
              tabindex="0"
              aria-label={`Inspect ${item.label}`}
              onmouseenter={() => (hoveredSeries = item.key)}
              onmouseleave={() => (hoveredSeries = null)}
              onclick={() => {
                const href = childHref(item)
                if (href) void goto(href)
              }}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  const href = childHref(item)
                  if (href) void goto(href)
                }
              }}
            >
              {#if item.defectRate > 0.1}
                <circle
                  {cx}
                  {cy}
                  r={r + 3}
                  fill="none"
                  stroke={SEMANTIC_COLORS.neg}
                  stroke-width="1.5"
                  stroke-dasharray="2 2"
                />
              {/if}
              <circle
                {cx}
                {cy}
                {r}
                fill={item.color}
                fill-opacity="0.72"
                stroke={item.color}
                stroke-width="1.5"
              >
                <title>
                  {item.label}: {item.runs} runs · {item.prsMerged} PRs · {fmtCurrency(
                    item.costUsd,
                  )} · +{fmtInt(item.linesAdded)}/-{fmtInt(item.linesDeleted)} LOC · {(
                    item.defectRate * 100
                  ).toFixed(1)}% defects
                </title>
              </circle>
              <text
                x={cx + r + 5}
                y={cy + 3}
                class="fill-foreground font-mono text-[10px] font-medium"
              >
                {item.label}
              </text>
            </g>
          {/each}
        </svg>
      </div>
    {/if}

    <!-- 5. Model Usage & Spend + Breakdown Table ------------------------------- -->
    <ModelSpendPanel
      runs={enrichedRuns}
      sliceBy={effectiveSliceBy}
      onSelectSlice={(sliceKey) => {
        const found = children.find((c) => c.key === sliceKey)
        if (found) {
          const href = childHref(found)
          if (href) void goto(href)
        }
      }}
    />

    {#if hasMultipleChildren}
      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>{childGroupLabel} Breakdown</span>
          <span class="font-mono text-[10px] text-muted-foreground">
            Hover row to highlight charts · click to drill down
          </span>
        </div>
        <div class={metricsStyles.tableWrap}>
          <table class={metricsStyles.table}>
            <thead>
              <tr>
                <th class={metricsStyles.th}>{childGroupLabel}</th>
                <th
                  class={`${metricsStyles.thSortable} text-right`}
                  onclick={() => toggleSort('runs')}
                >
                  Flows {sortCol === 'runs' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
                </th>
                <th class={`${metricsStyles.th} text-right`}>Success</th>
                <th
                  class={`${metricsStyles.thSortable} text-right`}
                  onclick={() => toggleSort('spend')}
                >
                  Spend {sortCol === 'spend' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
                </th>
                <th class={`${metricsStyles.th} text-right`}>$/PR</th>
                <th
                  class={`${metricsStyles.thSortable} text-right`}
                  onclick={() => toggleSort('saved')}
                >
                  Saved {sortCol === 'saved' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
                </th>
                <th
                  class={`${metricsStyles.thSortable} text-right`}
                  onclick={() => toggleSort('prs')}
                >
                  PRs {sortCol === 'prs' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
                </th>
                <th
                  class={`${metricsStyles.thSortable} text-right`}
                  onclick={() => toggleSort('defect')}
                >
                  Defect % {sortCol === 'defect' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
                </th>
                <th
                  class={`${metricsStyles.thSortable} text-right`}
                  onclick={() => toggleSort('loc')}
                >
                  LOC diffstat {sortCol === 'loc' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
                </th>
              </tr>
            </thead>
            <tbody>
              {#each sortedChildren as child (child.key)}
                {@const href = childHref(child)}
                {@const diff = computeDiffBlocks(child.linesAdded, child.linesDeleted, 5)}
                <tr
                  class="transition-colors hover:bg-muted/40"
                  style={`opacity: ${hoveredSeries && hoveredSeries !== child.key ? 0.4 : 1}`}
                  onmouseenter={() => (hoveredSeries = child.key)}
                  onmouseleave={() => (hoveredSeries = null)}
                >
                  <td class={metricsStyles.td}>
                    <div class="flex items-center gap-2">
                      <span
                        class="inline-block size-2 shrink-0 rounded-full"
                        style={`background: ${child.color}`}
                      ></span>
                      {#if href}
                        <a {href} class="font-medium underline-offset-2 hover:underline">
                          {child.label}
                        </a>
                      {:else}
                        <span class="text-muted-foreground">{child.label}</span>
                      {/if}
                    </div>
                  </td>
                  <td class={`${metricsStyles.td} text-right`}>
                    <div class="inline-flex items-center gap-2">
                      {#if child.sparkRuns.length > 1}
                        <svg width="42" height="14" aria-hidden="true">
                          <path
                            d={buildSparklinePath(child.sparkRuns, 42, 14)}
                            fill="none"
                            stroke={child.color}
                            stroke-width="1.25"
                          />
                        </svg>
                      {/if}
                      <span>{child.runs}</span>
                    </div>
                  </td>
                  <td
                    class={`${metricsStyles.td} text-right ${child.successRate >= 0.9 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}
                  >
                    {(child.successRate * 100).toFixed(0)}%
                  </td>
                  <td class={`${metricsStyles.td} text-right`}>
                    {child.costUsd > 0 ? fmtCurrency(child.costUsd) : '—'}
                  </td>
                  <td class={`${metricsStyles.tdMuted} text-right`}>
                    {child.costPerPr !== null ? fmtCurrency(child.costPerPr) : '—'}
                  </td>
                  <td
                    class={`${metricsStyles.td} text-right text-emerald-600 dark:text-emerald-400`}
                  >
                    {child.laborSavedHours}h
                  </td>
                  <td class={`${metricsStyles.td} text-right`}>{child.prsMerged}</td>
                  <td
                    class={`${metricsStyles.td} text-right ${child.defectRate > 0.1 ? 'text-rose-600 dark:text-rose-400' : child.defectRate > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}
                  >
                    {child.prsMerged > 0 ? `${(child.defectRate * 100).toFixed(1)}%` : '—'}
                  </td>
                  <td class={`${metricsStyles.td} text-right`}>
                    {#if child.locChurn > 0}
                      <div class="inline-flex items-center gap-1.5">
                        <span class={metricsStyles.diffAdd}>+{fmtCompact(child.linesAdded)}</span>
                        <span class={metricsStyles.diffDel}>-{fmtCompact(child.linesDeleted)}</span>
                        <span class={metricsStyles.diffBlocks} aria-hidden="true">
                          {#each Array(diff.green) as _, i (`dg-${i}`)}
                            <span class={metricsStyles.diffBlockAdd}></span>
                          {/each}
                          {#each Array(diff.red) as _, i (`dr-${i}`)}
                            <span class={metricsStyles.diffBlockDel}></span>
                          {/each}
                        </span>
                      </div>
                    {:else}
                      <span class="text-muted-foreground">—</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    {/if}
  </div>
</div>

<!-- Docked Bottom Legend Toolbar (stays pinned while scrolling charts) -->
{#if effectiveSeriesMode === 'children' && children.length > 0}
  <div class={metricsStyles.bottomToolbar} aria-label="Series legend">
    <span class="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
      {childGroupPluralLabel}:
    </span>
    <div class="flex flex-wrap items-center gap-1 font-mono text-[10px]">
      {#each children as child (child.key)}
        <button
          type="button"
          class={metricsStyles.legendChip}
          style={`opacity: ${hoveredSeries && hoveredSeries !== child.key ? 0.3 : 1}`}
          onmouseenter={() => (hoveredSeries = child.key)}
          onmouseleave={() => (hoveredSeries = null)}
          onclick={() => {
            const href = childHref(child)
            if (href) void goto(href)
          }}
        >
          <span class="inline-block size-2 rounded-full" style={`background: ${child.color}`}
          ></span>
          <span class="text-foreground">{child.label}</span>
          <span class="text-muted-foreground">({child.runs})</span>
        </button>
      {/each}
    </div>
  </div>
{/if}

<WorkItemDetailDrawer
  item={selectedWorkItem}
  {owner}
  {fromDate}
  {toDate}
  granularity={metrics.granularity}
  onClose={() => (selectedWorkItem = null)}
/>
