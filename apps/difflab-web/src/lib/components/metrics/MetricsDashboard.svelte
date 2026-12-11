<script lang="ts">
  import { goto } from '$app/navigation'
  import { Badge } from '@cloudvoyant/helical-svelte'
  import { Download, Info } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    metrics: MetricsApiPayload | null
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    basePath: string
    initialTab?: 'overview' | 'flows' | 'history'
    initialFrom: string
    initialTo: string
    initialGranularity: 'week' | 'month' | 'year'
    initialExecutorType?: 'human' | 'bot' | null
    initialMine?: boolean
  }

  let {
    metrics,
    owner,
    workspaceKey = null,
    repoFilter = null,
    basePath,
    initialTab = 'overview',
    initialFrom,
    initialTo,
    initialGranularity,
    initialExecutorType = null,
    initialMine = false,
  }: Props = $props()

  let activeTab = $state<'overview' | 'flows' | 'history'>('overview')
  let fromDate = $state('')
  let toDate = $state('')
  let showFormula = $state(false)

  $effect(() => {
    activeTab = initialTab
    fromDate = initialFrom
    toDate = initialTo
  })

  function buildUrl(overrides: Record<string, string | null | undefined>): string {
    const params = new URLSearchParams()
    const merged: Record<string, string | null | undefined> = {
      repoFilter: repoFilter ?? undefined,
      granularity: initialGranularity,
      from: fromDate || initialFrom,
      to: toDate || initialTo,
      executorType: initialExecutorType ?? undefined,
      mine: initialMine ? 'true' : undefined,
      tab: activeTab,
      ...overrides,
    }
    for (const [k, v] of Object.entries(merged)) {
      if (v) params.set(k, v)
    }
    const qs = params.toString()
    return qs ? `${basePath}?${qs}` : basePath
  }

  function buildCsvHref(): string {
    const params = new URLSearchParams()
    if (workspaceKey) params.set('workspaceKey', workspaceKey)
    if (repoFilter) params.set('repoFilter', repoFilter)
    if (initialExecutorType) params.set('executorType', initialExecutorType)
    if (initialMine) params.set('mine', 'true')
    params.set('granularity', initialGranularity)
    if (fromDate) params.set('from', fromDate)
    if (toDate) params.set('to', toDate)
    params.set('format', 'csv')
    return `/api/metrics?${params.toString()}`
  }

  function fmtUsd(micros: number): string {
    return `$${(micros / 1_000_000).toFixed(2)}`
  }

  function fmtUsdOptional(micros: number, runs: number): string {
    if (micros <= 0 && runs > 0) return '—'
    return fmtUsd(micros)
  }

  function fmtTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
    return String(n)
  }

  function fmtTokensOptional(n: number, runs: number): string {
    if (n <= 0 && runs > 0) return '—'
    return fmtTokens(n)
  }

  function fmtDuration(ms: number): string {
    if (ms <= 0) return '0s'
    const sec = Math.round(ms / 1000)
    const hr = Math.floor(sec / 3600)
    const min = Math.floor((sec % 3600) / 60)
    const rem = sec % 60
    if (hr > 0) return `${hr}h ${min}m`
    return min > 0 ? `${min}m ${rem}s` : `${rem}s`
  }

  function fmtPct(rate: number): string {
    return `${(rate * 100).toFixed(1)}%`
  }

  const autospec = $derived(metrics?.byFlow.find((f) => f.flowName === 'autospec') ?? null)
  const autoreview = $derived(metrics?.byFlow.find((f) => f.flowName === 'autoreview') ?? null)
  const automerge = $derived(metrics?.byFlow.find((f) => f.flowName === 'automerge') ?? null)
  const totalTokens = $derived(
    metrics
      ? metrics.totals.tokensInput + metrics.totals.tokensOutput + metrics.totals.tokensCached
      : 0,
  )
  const hasUsage = $derived(
    metrics ? totalTokens > 0 || metrics.totals.costUsdMicros > 0 : false,
  )
  const hasForgePrData = $derived(
    metrics
      ? metrics.totals.prsMerged > 0 ||
          metrics.totals.linesAdded > 0 ||
          metrics.totals.linesDeleted > 0
      : false,
  )
  const hasBugData = $derived(
    metrics ? metrics.totals.bugsTracked > 0 || metrics.totals.defectsCaused > 0 : false,
  )
  const prsLinked = $derived(metrics?.totals.custom.prsLinked ?? 0)
  const maxBucketRuns = $derived(
    metrics ? Math.max(1, ...metrics.buckets.map((b) => b.counters.runs)) : 1,
  )
  const workspaceBreakdown = $derived.by(() => {
    if (!metrics) return []
    const map = new Map<
      string,
      { workspaceKey: string; runs: number; succeeded: number; prsLinked: number; durationMs: number }
    >()
    for (const run of metrics.recentRuns) {
      const key = run.workspaceKey ?? 'UNSCOPED'
      const cur = map.get(key) ?? {
        workspaceKey: key,
        runs: 0,
        succeeded: 0,
        prsLinked: 0,
        durationMs: 0,
      }
      cur.runs += 1
      if (run.status === 'succeeded') cur.succeeded += 1
      if (run.externalPrRef) cur.prsLinked += 1
      cur.durationMs += run.durationMs ?? 0
      map.set(key, cur)
    }
    return [...map.values()].sort((a, b) => b.runs - a.runs)
  })
</script>

<div class={metricsStyles.page}>
  <div class={metricsStyles.headerBar}>
    <div class={metricsStyles.titleGroup}>
      <h1 class={metricsStyles.title}>Metrics</h1>
      <Badge variant="outline">
        {owner}{workspaceKey ? ` / ${workspaceKey}` : ''}{repoFilter ? ` / ${repoFilter}` : ''}
      </Badge>
      <div class={metricsStyles.segmented} role="tablist" aria-label="Metrics views">
        {#each ['overview', 'flows', 'history'] as const as tab (tab)}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            class={activeTab === tab
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => {
              activeTab = tab
              void goto(buildUrl({ tab }), { replaceState: true, noScroll: true })
            }}
          >
            {tab[0]?.toUpperCase()}{tab.slice(1)}
          </button>
        {/each}
      </div>
    </div>

    <div class={metricsStyles.controlsRow}>
      <div class={metricsStyles.segmented} aria-label="Attribution filter">
        <button
          type="button"
          class={!initialMine ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}
          onclick={() => void goto(buildUrl({ mine: null }))}
        >
          Team
        </button>
        <button
          type="button"
          class={initialMine ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}
          onclick={() => void goto(buildUrl({ mine: 'true' }))}
        >
          Mine
        </button>
      </div>

      <div class={metricsStyles.segmented} aria-label="Executor filter">
        {#each [{ id: null, label: 'All' }, { id: 'human', label: 'Human' }, { id: 'bot', label: 'Bot' }] as const as opt (opt.label)}
          <button
            type="button"
            class={initialExecutorType === opt.id
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => void goto(buildUrl({ executorType: opt.id }))}
          >
            {opt.label}
          </button>
        {/each}
      </div>

      <div class={metricsStyles.segmented} aria-label="Granularity">
        {#each ['week', 'month', 'year'] as const as g (g)}
          <button
            type="button"
            class={initialGranularity === g
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => void goto(buildUrl({ granularity: g }))}
          >
            {g[0]?.toUpperCase()}{g.slice(1)}
          </button>
        {/each}
      </div>

      <input
        type="date"
        aria-label="From date"
        class={metricsStyles.dateInput}
        min={metrics?.orgCreatedAt.slice(0, 10)}
        bind:value={fromDate}
        onchange={() => void goto(buildUrl({ from: fromDate }))}
      />
      <span class="text-muted-foreground">–</span>
      <input
        type="date"
        aria-label="To date"
        class={metricsStyles.dateInput}
        bind:value={toDate}
        onchange={() => void goto(buildUrl({ to: toDate }))}
      />

      <a
        href={buildCsvHref()}
        download
        class="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
      >
        <Download class="size-3.5" aria-hidden="true" />
        CSV
      </a>
    </div>
  </div>

  {#if !metrics}
    <div class={metricsStyles.emptyState}>
      <p class="font-medium text-foreground">No metrics available for this scope.</p>
      <p>Run a flow with Difflab MCP and sync via <code>difflab sync</code> to populate metrics.</p>
    </div>
  {:else if activeTab === 'overview'}
    <div class={metricsStyles.kpiGrid}>
      <div class={metricsStyles.kpiCard}>
        <span class={metricsStyles.kpiLabel}>
          {hasForgePrData ? 'PRs Merged' : prsLinked > 0 ? 'PRs Linked' : 'PRs Merged'}
        </span>
        <span class={metricsStyles.kpiValue}>
          {hasForgePrData ? metrics.totals.prsMerged : prsLinked > 0 ? prsLinked : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {hasForgePrData
            ? `${fmtPct(metrics.autorunRate)} autorun`
            : prsLinked > 0
              ? 'From flow handoffs'
              : 'Requires forge webhooks'}
        </span>
      </div>

      <div class={metricsStyles.kpiCard}>
        <span class={metricsStyles.kpiLabel}>LOC Changed</span>
        <span class={metricsStyles.kpiValue}>
          {hasForgePrData ? metrics.totals.linesAdded + metrics.totals.linesDeleted : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {hasForgePrData
            ? `+${metrics.totals.linesAdded} / -${metrics.totals.linesDeleted}`
            : 'Requires forge webhooks'}
        </span>
      </div>

      <div class={metricsStyles.kpiCard}>
        <span class={metricsStyles.kpiLabel}>Bugs Tracked</span>
        <span class={metricsStyles.kpiValue}>
          {hasBugData ? metrics.totals.bugsTracked : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {hasBugData ? `${metrics.totals.defectsCaused} attributed` : 'Requires tracker webhooks'}
        </span>
      </div>

      <div class={metricsStyles.kpiCard}>
        <span class={metricsStyles.kpiLabel}>Flow Success</span>
        <span class={metricsStyles.kpiValue}>
          {metrics.totals.runs > 0
            ? fmtPct(metrics.totals.succeeded / metrics.totals.runs)
            : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {metrics.totals.succeeded}/{metrics.totals.runs} runs · {hasBugData ? `${fmtPct(metrics.defectRate)} defect` : '0 defects'}
        </span>
      </div>

      <div class={metricsStyles.kpiCard}>
        <span class={metricsStyles.kpiLabel}>Total Spend</span>
        <span class={metricsStyles.kpiValue}>
          {hasUsage ? fmtUsd(metrics.totals.costUsdMicros) : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {hasUsage
            ? `${fmtTokens(totalTokens)} tok · ${metrics.totals.runs} runs`
            : `No usage captured · ${metrics.totals.runs} runs`}
        </span>
      </div>

      <div class={metricsStyles.kpiCard}>
        <div class="flex items-center justify-between">
          <span class={metricsStyles.kpiLabel}>Labor Saved (Est.)</span>
          <button
            type="button"
            aria-label="Labor saved formula"
            class="text-muted-foreground hover:text-foreground"
            onclick={() => (showFormula = !showFormula)}
          >
            <Info class="size-3.5" />
          </button>
        </div>
        <span class={metricsStyles.kpiValue}>{metrics.laborSaved.hours} hrs</span>
        <span class={metricsStyles.kpiMeta}>
          ~${metrics.laborSaved.usd.toFixed(0)} at ${metrics.laborSaved.formula.hourlyRateUsd}/hr
        </span>
      </div>
    </div>

    {#if showFormula}
      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelBody}>
          <p class="font-mono text-[11px] text-muted-foreground">
            Formula (derived at query time, never from CI runtime): succeeded flow runs × baseline
            minutes ({JSON.stringify(metrics.laborSaved.formula.flowMinutes)}) + autorun LOC ×
            {metrics.laborSaved.formula.minutesPer100Loc} min / 100 LOC, valued at $
            {metrics.laborSaved.formula.hourlyRateUsd}/hr.
          </p>
        </div>
      </div>
    {/if}

    {#if metrics.buckets.length > 0}
      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Flow volume by {metrics.granularity}</span>
          <span class="font-mono text-[10px] text-muted-foreground">
            {metrics.totals.runs} total runs · {metrics.totals.succeeded} succeeded
          </span>
        </div>
        <div class={`${metricsStyles.panelBody} flex flex-col gap-2 font-mono text-[11px]`}>
          {#each metrics.buckets as bucket (bucket.bucketStart)}
            <div class="grid grid-cols-[88px_1fr_96px] items-center gap-3">
              <span class="text-muted-foreground">{bucket.bucketStart}</span>
              <div class={metricsStyles.barTrack}>
                <div
                  class={metricsStyles.barFill}
                  style={`width: ${Math.max(4, Math.round((bucket.counters.runs / maxBucketRuns) * 100))}%`}
                ></div>
              </div>
              <span class="text-right tabular-nums">
                {bucket.counters.runs} ({bucket.counters.succeeded} ok)
              </span>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <div class={metricsStyles.panel}>
      <div class={metricsStyles.panelHeader}>
        <span class={metricsStyles.panelTitle}>Delivery &amp; spend by {metrics.granularity}</span>
        <span class="font-mono text-[10px] text-muted-foreground">
          Org created {metrics.orgCreatedAt.slice(0, 10)}
        </span>
      </div>
      <div class={metricsStyles.tableWrap}>
        <table class={metricsStyles.table}>
          <thead>
            <tr>
              <th class={metricsStyles.th}>Bucket</th>
              <th class={`${metricsStyles.th} text-right`}>Runs</th>
              <th class={`${metricsStyles.th} text-right`}>Succeeded</th>
              <th class={`${metricsStyles.th} text-right`}>PRs</th>
              <th class={`${metricsStyles.th} text-right`}>LOC (+/-)</th>
              <th class={`${metricsStyles.th} text-right`}>Bugs</th>
              <th class={`${metricsStyles.th} text-right`}>Tokens</th>
              <th class={`${metricsStyles.th} text-right`}>Spend</th>
            </tr>
          </thead>
          <tbody>
            {#each metrics.buckets as bucket (bucket.bucketStart)}
              {@const bucketTokens =
                bucket.counters.tokensInput +
                bucket.counters.tokensOutput +
                bucket.counters.tokensCached}
              {@const bucketPrs =
                bucket.counters.prsMerged > 0
                  ? bucket.counters.prsMerged
                  : (bucket.counters.custom.prsLinked ?? 0)}
              <tr>
                <td class={metricsStyles.td}>{bucket.bucketStart}</td>
                <td class={`${metricsStyles.td} text-right`}>{bucket.counters.runs}</td>
                <td class={`${metricsStyles.td} text-right`}>{bucket.counters.succeeded}</td>
                <td class={`${metricsStyles.td} text-right`}>
                  {bucketPrs > 0 ? bucketPrs : '—'}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {bucket.counters.linesAdded + bucket.counters.linesDeleted > 0
                    ? `+${bucket.counters.linesAdded} / -${bucket.counters.linesDeleted}`
                    : '—'}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {bucket.counters.bugsTracked > 0 ? bucket.counters.bugsTracked : '—'}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtTokensOptional(bucketTokens, bucket.counters.runs)}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtUsdOptional(bucket.counters.costUsdMicros, bucket.counters.runs)}
                </td>
              </tr>
            {:else}
              <tr>
                <td colspan="8" class={`${metricsStyles.tdMuted} text-center`}>
                  No buckets recorded in this range.
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>

    {#if !workspaceKey && workspaceBreakdown.length > 0}
      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Workspaces (recent sample)</span>
          <span class="font-mono text-[10px] text-muted-foreground">Click to drill down</span>
        </div>
        <div class={metricsStyles.tableWrap}>
          <table class={metricsStyles.table}>
            <thead>
              <tr>
                <th class={metricsStyles.th}>Workspace</th>
                <th class={`${metricsStyles.th} text-right`}>Runs</th>
                <th class={`${metricsStyles.th} text-right`}>Succeeded</th>
                <th class={`${metricsStyles.th} text-right`}>PRs Linked</th>
                <th class={`${metricsStyles.th} text-right`}>Total Time</th>
              </tr>
            </thead>
            <tbody>
              {#each workspaceBreakdown as ws (ws.workspaceKey)}
                <tr>
                  <td class={metricsStyles.td}>
                    <a
                      href={`/${encodeURIComponent(owner)}/${encodeURIComponent(ws.workspaceKey)}/metrics?granularity=${initialGranularity}&from=${fromDate}&to=${toDate}`}
                      class="underline-offset-2 hover:underline"
                    >
                      {ws.workspaceKey}
                    </a>
                  </td>
                  <td class={`${metricsStyles.td} text-right`}>{ws.runs}</td>
                  <td class={`${metricsStyles.td} text-right`}>{ws.succeeded}</td>
                  <td class={`${metricsStyles.td} text-right`}>
                    {ws.prsLinked > 0 ? ws.prsLinked : '—'}
                  </td>
                  <td class={`${metricsStyles.td} text-right`}>{fmtDuration(ws.durationMs)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    {/if}
  {:else if activeTab === 'flows'}
    <div class={metricsStyles.funnelGrid}>
      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Autospec</span>
          <Badge variant="outline">Spec funnel</Badge>
        </div>
        <div class={`${metricsStyles.panelBody} flex flex-col gap-2 font-mono`}>
          <div class="flex justify-between">
            <span>Runs</span>
            <span>{autospec?.counters.runs ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>Executed</span>
            <span>{autospec?.counters.custom.executed ?? autospec?.counters.succeeded ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>PRs linked</span>
            <span>{autospec?.counters.custom.prsLinked ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>Defects caused</span>
            <span>{autospec?.counters.defectsCaused ?? 0}</span>
          </div>
          <div class="flex justify-between text-muted-foreground">
            <span>Spend</span>
            <span>
              {fmtUsdOptional(autospec?.counters.costUsdMicros ?? 0, autospec?.counters.runs ?? 0)}
            </span>
          </div>
        </div>
      </div>

      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Autoreview</span>
          <Badge variant="outline">Code review</Badge>
        </div>
        <div class={`${metricsStyles.panelBody} flex flex-col gap-2 font-mono`}>
          <div class="flex justify-between">
            <span>Runs</span>
            <span>{autoreview?.counters.runs ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>Succeeded</span>
            <span>{autoreview?.counters.succeeded ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>Avg duration</span>
            <span>
              {fmtDuration(
                autoreview && autoreview.counters.runs > 0
                  ? autoreview.counters.durationMs / autoreview.counters.runs
                  : 0,
              )}
            </span>
          </div>
          <div class="flex justify-between text-muted-foreground">
            <span>Spend</span>
            <span>{fmtUsd(autoreview?.counters.costUsdMicros ?? 0)}</span>
          </div>
        </div>
      </div>

      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Automerge</span>
          <Badge variant="outline">Merge safety</Badge>
        </div>
        <div class={`${metricsStyles.panelBody} flex flex-col gap-2 font-mono`}>
          <div class="flex justify-between">
            <span>Runs / Auto-merged</span>
            <span>{automerge?.counters.runs ?? 0} / {metrics.totals.prsAutomerged}</span>
          </div>
          <div class="flex justify-between">
            <span>Defects caused</span>
            <span>{automerge?.counters.defectsCaused ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>PRs autorun / Cycles</span>
            <span>{fmtPct(metrics.autorunRate)} · {metrics.avgReviewCycles.toFixed(1)}</span>
          </div>
          <div class="flex justify-between text-muted-foreground">
            <span>Spend</span>
            <span>{fmtUsd(automerge?.counters.costUsdMicros ?? 0)}</span>
          </div>
        </div>
      </div>
    </div>

    <div class={metricsStyles.panel}>
      <div class={metricsStyles.panelHeader}>
        <span class={metricsStyles.panelTitle}>All flows</span>
      </div>
      <div class={metricsStyles.tableWrap}>
        <table class={metricsStyles.table}>
          <thead>
            <tr>
              <th class={metricsStyles.th}>Flow</th>
              <th class={`${metricsStyles.th} text-right`}>Runs</th>
              <th class={`${metricsStyles.th} text-right`}>Succeeded</th>
              <th class={`${metricsStyles.th} text-right`}>Defects</th>
              <th class={`${metricsStyles.th} text-right`}>Tokens</th>
              <th class={`${metricsStyles.th} text-right`}>Spend</th>
              <th class={`${metricsStyles.th} text-right`}>Total Time</th>
            </tr>
          </thead>
          <tbody>
            {#each metrics.byFlow as row (row.flowName)}
              <tr>
                <td class={metricsStyles.td}>{row.flowName}</td>
                <td class={`${metricsStyles.td} text-right`}>{row.counters.runs}</td>
                <td class={`${metricsStyles.td} text-right`}>{row.counters.succeeded}</td>
                <td class={`${metricsStyles.td} text-right`}>{row.counters.defectsCaused}</td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtTokensOptional(
                    row.counters.tokensInput +
                      row.counters.tokensOutput +
                      row.counters.tokensCached,
                    row.counters.runs,
                  )}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtUsdOptional(row.counters.costUsdMicros, row.counters.runs)}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtDuration(row.counters.durationMs)}
                </td>
              </tr>
            {:else}
              <tr>
                <td colspan="7" class={`${metricsStyles.tdMuted} text-center`}>
                  No flow runs in this scope.
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {:else}
    <div class={metricsStyles.panel}>
      <div class={metricsStyles.panelHeader}>
        <span class={metricsStyles.panelTitle}>Recent flow runs &amp; attribution</span>
      </div>
      <div class={metricsStyles.tableWrap}>
        <table class={metricsStyles.table}>
          <thead>
            <tr>
              <th class={metricsStyles.th}>Flow</th>
              <th class={metricsStyles.th}>Workspace</th>
              <th class={metricsStyles.th}>PR</th>
              <th class={metricsStyles.th}>Executor</th>
              <th class={metricsStyles.th}>Contribution</th>
              <th class={metricsStyles.th}>Status</th>
              <th class={`${metricsStyles.th} text-right`}>Spend</th>
              <th class={metricsStyles.th}>Started</th>
            </tr>
          </thead>
          <tbody>
            {#each metrics.recentRuns as run (run.id)}
              <tr>
                <td class={metricsStyles.td}>{run.flowName}</td>
                <td class={metricsStyles.tdMuted}>{run.workspaceKey ?? '—'}</td>
                <td class={metricsStyles.tdMuted}>
                  {#if run.externalPrRef}
                    <a
                      href={run.externalPrRef}
                      target="_blank"
                      rel="noreferrer"
                      class="underline-offset-2 hover:underline"
                    >
                      #{run.externalPrRef.split('/').at(-1)}
                    </a>
                  {:else}
                    —
                  {/if}
                </td>
                <td class={metricsStyles.td}>{run.executorType}</td>
                <td class={metricsStyles.tdMuted}>{run.humanContribution ?? '—'}</td>
                <td class={metricsStyles.td}>{run.status}</td>
                <td class={`${metricsStyles.td} text-right`}>
                  {run.costUsdMicros != null ? fmtUsd(run.costUsdMicros) : '—'}
                </td>
                <td class={metricsStyles.tdMuted}>{run.startedAt.slice(0, 16)}</td>
              </tr>
            {:else}
              <tr>
                <td colspan="8" class={`${metricsStyles.tdMuted} text-center`}>
                  No flow runs recorded in this date range.
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {/if}
</div>
