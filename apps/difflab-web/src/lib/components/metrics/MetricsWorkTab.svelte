<script lang="ts">
  import { replaceState } from '$app/navigation'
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
    AlertTriangle,
    Bug,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    CircleDashed,
    CircleDot,
    CircleX,
    Download,
    ExternalLink,
    GitBranch,
    GitPullRequest,
    Play,
    Search,
    TrendingUp,
    X,
    XCircle,
  } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/api/services/metrics/index.js'
  import {
    buildWorkItems,
    colorForSeriesKey,
    computeDiffBlocks,
    enrichFlowRuns,
    fmtCompact,
    fmtCurrency,
    formatDurationMs,
    formatHarnessLabel,
    formatRelativeAge,
    shortModelName,
    type WorkItemGroupBy,
  } from './charts.js'
  import MetricsFilterControls from './MetricsFilterControls.svelte'
  import { metricsStyles } from './styles.js'
  import WorkItemDetailDrawer from './WorkItemDetailDrawer.svelte'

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
    initialWorkKey?: string | null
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
    initialWorkKey = null,
  }: Props = $props()

  // Filter, group, sort & selection state
  let groupBy = $state<WorkItemGroupBy>('issue')
  let statusFilter = $state<'all' | 'outliers' | 'bugs' | 'failed'>('all')
  let searchQuery = $state('')
  let sortCol = $state<'cost' | 'runs' | 'loc' | 'duration' | 'defects' | 'recent'>('cost')
  let sortDir = $state<'desc' | 'asc'>('desc')
  let selectedWorkKey = $state<string | null>(null)
  let expandedGroups = $state<Record<string, boolean>>({})

  function toggleGroup(key: string) {
    expandedGroups = { ...expandedGroups, [key]: !expandedGroups[key] }
  }

  $effect(() => {
    if (initialWorkKey) {
      selectedWorkKey = initialWorkKey
    }
  })

  const enrichedRuns = $derived(enrichFlowRuns(metrics.recentRuns, metrics.modelUsage))
  const summary = $derived(buildWorkItems(enrichedRuns, groupBy))
  const workItems = $derived(summary.items)

  const selectedItem = $derived(
    selectedWorkKey ? (workItems.find((w) => w.key === selectedWorkKey) ?? null) : null,
  )

  const bugCount = $derived(workItems.filter((w) => w.isBug).length)
  const failedCount = $derived(workItems.filter((w) => w.finalStatus !== 'success').length)

  const statusSelectItems = $derived([
    { value: 'all', label: 'All statuses', count: null as number | null },
    { value: 'outliers', label: 'Outliers', count: summary.outlierCount },
    { value: 'bugs', label: 'Bugs', count: bugCount },
    { value: 'failed', label: 'Failed', count: failedCount },
  ])

  const groupByItems: Array<{ value: WorkItemGroupBy; label: string; menuLabel: string }> = [
    { value: 'issue', label: 'Issues', menuLabel: 'Issues' },
    { value: 'pr', label: 'PRs', menuLabel: 'Pull Requests' },
    { value: 'branch', label: 'Branches', menuLabel: 'Branches' },
    { value: 'run', label: 'Runs', menuLabel: 'Runs' },
  ]

  const activeGroupLabel = $derived(
    groupByItems.find((i) => i.value === groupBy)?.label ?? 'Issues',
  )

  const filteredItems = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = workItems.filter((item) => {
      if (statusFilter === 'outliers' && !item.isOutlier) return false
      if (statusFilter === 'bugs' && !item.isBug) return false
      if (statusFilter === 'failed' && item.finalStatus === 'success') return false
      if (q) {
        const hay = [
          item.displayRef,
          item.title ?? '',
          item.branchName ?? '',
          item.repoLabel,
          item.workspaceKey,
          ...item.flowChain.map((s) => s.flowName),
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    const mul = sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      if (sortCol === 'recent') return a.lastRunAt.localeCompare(b.lastRunAt) * mul
      const av =
        sortCol === 'cost'
          ? a.totalCostUsd
          : sortCol === 'runs'
            ? a.runCount
            : sortCol === 'loc'
              ? a.locChurn
              : sortCol === 'duration'
                ? a.totalDurationMs
                : a.defectsCaused
      const bv =
        sortCol === 'cost'
          ? b.totalCostUsd
          : sortCol === 'runs'
            ? b.runCount
            : sortCol === 'loc'
              ? b.locChurn
              : sortCol === 'duration'
                ? b.totalDurationMs
                : b.defectsCaused
      return (av - bv) * mul || b.totalCostUsd - a.totalCostUsd
    })
    return list
  })

  function openWorkDrawer(key: string) {
    selectedWorkKey = key
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('tab', 'data')
      url.searchParams.set('work', key)
      replaceState(url, {})
    }
  }

  function closeWorkDrawer() {
    selectedWorkKey = null
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.delete('work')
      replaceState(url, {})
    }
  }

  function toggleSort(col: typeof sortCol) {
    if (sortCol === col) {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc'
    } else {
      sortCol = col
      sortDir = 'desc'
    }
  }

  function clearAllFilters() {
    statusFilter = 'all'
    searchQuery = ''
  }

  function exportFilteredCsv() {
    if (typeof document === 'undefined') return
    const headers = [
      'ref',
      'type',
      'title',
      'workspace',
      'repo',
      'flow_chain',
      'runs',
      'retries',
      'cost_usd',
      'lines_added',
      'lines_deleted',
      'duration_ms',
      'defects',
      'status',
      'outlier',
      'pr_url',
      'issue_ref',
      'last_run_at',
    ]
    const csvRows = [
      headers.join(','),
      ...filteredItems.map((w) =>
        [
          w.displayRef,
          w.type,
          w.title ?? '',
          w.workspaceKey,
          w.repoLabel,
          w.flowChain
            .map((s) => (s.count > 1 ? `${s.flowName} x${s.count}` : s.flowName))
            .join(' -> '),
          w.runCount,
          w.retryCount,
          w.totalCostUsd.toFixed(4),
          w.linesAdded,
          w.linesDeleted,
          w.totalDurationMs,
          w.defectsCaused,
          w.finalStatus,
          w.isOutlier ? 'true' : 'false',
          w.prUrl ?? '',
          w.issueRef ?? '',
          w.lastRunAt,
        ]
          .map((v) => `"${String(v).replaceAll('"', '""')}"`)
          .join(','),
      ),
    ]
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `difflab-work-items-${fromDate}-${toDate}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const hasActiveFilter = $derived(statusFilter !== 'all' || searchQuery.trim() !== '')
</script>

<!-- Data Secondary Toolbar (icon-driven dropdowns + search + unified Actor filter) -->
<div class={metricsStyles.secondaryToolbar}>
  <div class="flex flex-wrap items-center gap-1.5">
    <div class="relative">
      <Search class="pointer-events-none absolute left-2 top-1.5 size-3 text-muted-foreground" />
      <input
        type="search"
        aria-label="Filter work items"
        placeholder="Search ref, PR, flow…"
        class={`${metricsStyles.searchInput} pl-6`}
        bind:value={searchQuery}
      />
    </div>

    <!-- Grouping selector: dynamic entity icon + short plural label -->
    <Select
      items={groupByItems}
      value={[groupBy]}
      size="sm"
      onValueChange={(d) => {
        const v = d.value[0]
        if (v === 'issue' || v === 'pr' || v === 'branch' || v === 'run') {
          groupBy = v
          expandedGroups = {}
        }
      }}
      class="w-auto min-w-0"
    >
      <SelectTrigger
        aria-label="Group by"
        title="Group rows by"
        class={metricsStyles.selectTrigger}
      >
        {#if groupBy === 'pr'}
          <GitPullRequest class="size-3 text-muted-foreground" aria-hidden="true" />
        {:else if groupBy === 'branch'}
          <GitBranch class="size-3 text-muted-foreground" aria-hidden="true" />
        {:else if groupBy === 'run'}
          <Play class="size-3 text-muted-foreground" aria-hidden="true" />
        {:else}
          <CircleDot class="size-3 text-muted-foreground" aria-hidden="true" />
        {/if}
        <span>{activeGroupLabel}</span>
        <SelectIndicator>
          <ChevronDown class="size-3 text-muted-foreground" aria-hidden="true" />
        </SelectIndicator>
      </SelectTrigger>
      <SelectContent class="min-w-36">
        {#each groupByItems as item (item.value)}
          <SelectItem {item}>
            <span class="inline-flex items-center gap-1.5">
              {#if item.value === 'pr'}
                <GitPullRequest class="size-3 text-muted-foreground" aria-hidden="true" />
              {:else if item.value === 'branch'}
                <GitBranch class="size-3 text-muted-foreground" aria-hidden="true" />
              {:else if item.value === 'run'}
                <Play class="size-3 text-muted-foreground" aria-hidden="true" />
              {:else}
                <CircleDot class="size-3 text-muted-foreground" aria-hidden="true" />
              {/if}
              <SelectItemText>{item.menuLabel}</SelectItemText>
            </span>
            <SelectItemIndicator>
              <Check class="size-3" aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        {/each}
      </SelectContent>
    </Select>

    <!-- Status filter: dynamic icon + urgency color + count when filtered -->
    <Select
      items={statusSelectItems}
      value={[statusFilter]}
      size="sm"
      onValueChange={(d) => {
        const v = d.value[0]
        if (v === 'all' || v === 'outliers' || v === 'bugs' || v === 'failed') statusFilter = v
      }}
      class="w-auto min-w-0"
    >
      <SelectTrigger
        aria-label="Filter by status"
        title="Filter by status"
        class={`${metricsStyles.selectTrigger} ${
          statusFilter === 'outliers'
            ? 'border-amber-500/40 text-amber-500 dark:text-amber-400'
            : statusFilter === 'bugs' || statusFilter === 'failed'
              ? 'border-rose-500/40 text-rose-500 dark:text-rose-400'
              : ''
        }`}
      >
        {#if statusFilter === 'outliers'}
          <TrendingUp class="size-3" aria-hidden="true" />
          <span class="tabular-nums">{summary.outlierCount}</span>
        {:else if statusFilter === 'bugs'}
          <Bug class="size-3" aria-hidden="true" />
          <span class="tabular-nums">{bugCount}</span>
        {:else if statusFilter === 'failed'}
          <CircleX class="size-3" aria-hidden="true" />
          <span class="tabular-nums">{failedCount}</span>
        {:else}
          <CircleDashed class="size-3 text-muted-foreground" aria-hidden="true" />
          <span>All</span>
        {/if}
        <SelectIndicator>
          <ChevronDown class="size-3 text-muted-foreground" aria-hidden="true" />
        </SelectIndicator>
      </SelectTrigger>
      <SelectContent class="min-w-36">
        {#each statusSelectItems as item (item.value)}
          <SelectItem {item}>
            <span class="inline-flex items-center gap-1.5">
              {#if item.value === 'outliers'}
                <TrendingUp class="size-3 text-amber-500" aria-hidden="true" />
              {:else if item.value === 'bugs'}
                <Bug class="size-3 text-rose-500" aria-hidden="true" />
              {:else if item.value === 'failed'}
                <CircleX class="size-3 text-rose-500" aria-hidden="true" />
              {:else}
                <CircleDashed class="size-3 text-muted-foreground" aria-hidden="true" />
              {/if}
              <SelectItemText>{item.label}</SelectItemText>
              {#if item.count !== null}
                <span class="ml-1 font-mono text-[10px] text-muted-foreground tabular-nums">
                  {item.count}
                </span>
              {/if}
            </span>
            <SelectItemIndicator>
              <Check class="size-3" aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        {/each}
      </SelectContent>
    </Select>
  </div>

  <div class="flex flex-wrap items-center gap-1.5">
    <MetricsFilterControls
      {owner}
      {workspaceKey}
      {repoFilter}
      tab="data"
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
    />
    <button
      type="button"
      aria-label="Export CSV"
      title="Export filtered rows as CSV"
      class={`${metricsStyles.exportLink} px-1.5`}
      onclick={exportFilteredCsv}
    >
      <Download class="size-3" aria-hidden="true" />
    </button>
  </div>
</div>

{#if hasActiveFilter}
  <div
    class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/15 px-4 py-1"
  >
    <div class="flex flex-wrap items-center gap-1.5">
      {#if statusFilter !== 'all'}
        <span class={metricsStyles.filterChip}>
          status: {statusFilter}
          <button type="button" class="cursor-pointer" onclick={() => (statusFilter = 'all')}>
            <X class="size-2.5" />
          </button>
        </span>
      {/if}
      {#if searchQuery.trim()}
        <span class={metricsStyles.filterChip}>
          search: "{searchQuery.trim()}"
          <button type="button" class="cursor-pointer" onclick={() => (searchQuery = '')}>
            <X class="size-2.5" />
          </button>
        </span>
      {/if}
    </div>
    <button
      type="button"
      class="cursor-pointer font-mono text-[10px] text-muted-foreground hover:text-foreground hover:underline"
      onclick={clearAllFilters}
    >
      Clear
    </button>
  </div>
{/if}

<!-- Full-bleed scrollable Data table with sticky header -->
<div class="min-h-0 flex-1 overflow-auto bg-background">
  <table class={metricsStyles.table}>
    <thead class="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
      <tr>
        <th class={metricsStyles.th}>Work Item / PR</th>
        <th class={metricsStyles.th}>Workspace</th>
        <th class={metricsStyles.th}>Flow Chain</th>
        <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('runs')}>
          Runs {sortCol === 'runs' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
        </th>
        <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('cost')}>
          Cost {sortCol === 'cost' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
        </th>
        <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('loc')}>
          LOC diffstat {sortCol === 'loc' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
        </th>
        <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('duration')}>
          Duration {sortCol === 'duration' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
        </th>
        <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('defects')}>
          Defects {sortCol === 'defects' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
        </th>
        <th class={metricsStyles.th}>Status</th>
        <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('recent')}>
          Last Run {sortCol === 'recent' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
        </th>
      </tr>
    </thead>
    <tbody>
      {#each filteredItems as item (item.key)}
        {@const diff = computeDiffBlocks(item.linesAdded, item.linesDeleted, 5)}
        {@const isHighCost = summary.p90CostUsd > 0 && item.totalCostUsd >= summary.p90CostUsd}
        {@const isExpanded = Boolean(expandedGroups[item.key])}
        <tr
          class="cursor-pointer transition-colors hover:bg-muted/35"
          onclick={() => openWorkDrawer(item.key)}
        >
          <td class={`${metricsStyles.td} max-w-[320px]`}>
            <div class="flex items-start gap-1.5">
              {#if groupBy !== 'run'}
                <button
                  type="button"
                  aria-label={isExpanded
                    ? `Collapse ${item.displayRef} runs`
                    : `Expand ${item.displayRef} runs`}
                  class="mt-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  onclick={(e) => {
                    e.stopPropagation()
                    toggleGroup(item.key)
                  }}
                >
                  {#if isExpanded}
                    <ChevronDown class="size-3" />
                  {:else}
                    <ChevronRight class="size-3" />
                  {/if}
                </button>
              {/if}
              <div class="min-w-0 flex-1 flex flex-col gap-0.5">
                <div class="flex items-center gap-1.5">
                  {#if item.issueRef}
                    <a
                      href={`https://linear.app/issue/${encodeURIComponent(item.issueRef)}`}
                      target="_blank"
                      rel="noreferrer"
                      class="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-semibold text-foreground hover:underline"
                      onclick={(e) => e.stopPropagation()}
                    >
                      {item.issueRef}
                    </a>
                  {/if}
                  {#if item.isOutlier}
                    <span
                      class="shrink-0 rounded bg-rose-500/15 px-1 py-0.5 text-[9px] font-semibold text-rose-600 dark:text-rose-400"
                    >
                      OUTLIER
                    </span>
                  {/if}
                  {#if item.isBug}
                    <span
                      class="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-semibold text-amber-600 dark:text-amber-400"
                    >
                      BUG
                    </span>
                  {/if}
                  {#if item.hasImportedRuns}
                    <span
                      class="shrink-0 rounded border border-border/80 bg-muted/60 px-1 py-0.5 text-[9px] font-medium uppercase tracking-wide text-muted-foreground"
                      title={`Imported from legacy ${item.importedFrom ?? 'store'} — click for compatibility notes`}
                    >
                      IMPORTED
                    </span>
                  {/if}
                  {#if item.prUrl}
                    <a
                      href={item.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      class="inline-flex min-w-0 items-center gap-1 truncate font-sans text-xs font-medium text-foreground hover:underline"
                      title={item.title ?? item.prUrl}
                      onclick={(e) => e.stopPropagation()}
                    >
                      <span class="truncate"
                        >{item.title ?? `${item.repoLabel} #${item.prNumber}`}</span
                      >
                      <ExternalLink class="size-3 shrink-0 text-muted-foreground" />
                    </a>
                  {:else}
                    <span class="truncate font-sans text-xs text-muted-foreground">
                      {item.title ?? item.branchName ?? item.displayRef}
                    </span>
                  {/if}
                </div>
                <span class="truncate text-[10px] text-muted-foreground">
                  {item.repoLabel}{item.prNumber ? ` · #${item.prNumber}` : ''}
                </span>
              </div>
            </div>
          </td>

          <td class={metricsStyles.td}>
            <a
              href={`/${encodeURIComponent(owner)}/${encodeURIComponent(item.workspaceKey)}/metrics?granularity=${metrics.granularity}&from=${fromDate}&to=${toDate}`}
              class="inline-flex items-center gap-1.5 hover:underline"
              onclick={(e) => e.stopPropagation()}
            >
              <span
                class="inline-block size-2 shrink-0 rounded-full"
                style={`background: ${item.workspaceColor}`}
              ></span>
              <span>{item.workspaceKey}</span>
            </a>
          </td>

          <td class={`${metricsStyles.td} max-w-[240px]`}>
            <div class="flex flex-wrap items-center gap-1 text-[10px]">
              {#each item.flowChain as step, idx (`${item.key}-${idx}`)}
                {#if idx > 0}
                  <span class="text-muted-foreground">→</span>
                {/if}
                <span class="inline-flex items-center gap-1 rounded bg-muted/60 px-1 py-0.25">
                  <span
                    class="inline-block size-1.5 rounded-full"
                    style={`background: ${step.color}`}
                  ></span>
                  <span class="text-foreground">{step.flowName}</span>
                  {#if step.count > 1}
                    <span
                      class={step.hasRetryFailure
                        ? 'font-semibold text-amber-600 dark:text-amber-400'
                        : 'text-muted-foreground'}
                    >
                      ×{step.count}
                    </span>
                  {/if}
                </span>
              {/each}
            </div>
          </td>

          <td class={`${metricsStyles.td} text-right`}>
            <span
              class={item.runCount >= 6
                ? 'rounded bg-rose-500/15 px-1.5 py-0.5 font-semibold text-rose-600 dark:text-rose-400'
                : item.runCount >= 4
                  ? 'rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-600 dark:text-amber-400'
                  : 'text-foreground'}
            >
              {item.runCount}
            </span>
          </td>

          <td
            class={`${metricsStyles.td} text-right font-semibold ${isHighCost ? 'text-rose-600 dark:text-rose-400' : item.totalCostUsd > 0 ? 'text-sky-600 dark:text-sky-400' : 'text-muted-foreground'}`}
          >
            {item.totalCostUsd > 0 ? fmtCurrency(item.totalCostUsd) : '—'}
          </td>

          <td class={`${metricsStyles.td} text-right`}>
            {#if item.locChurn > 0}
              <div class="inline-flex items-center gap-1.5">
                <span class={metricsStyles.diffAdd}>+{fmtCompact(item.linesAdded)}</span>
                <span class={metricsStyles.diffDel}>-{fmtCompact(item.linesDeleted)}</span>
                <span class={metricsStyles.diffBlocks} aria-hidden="true">
                  {#each Array(diff.green) as _, i (`wtg-${i}`)}
                    <span class={metricsStyles.diffBlockAdd}></span>
                  {/each}
                  {#each Array(diff.red) as _, i (`wtr-${i}`)}
                    <span class={metricsStyles.diffBlockDel}></span>
                  {/each}
                </span>
              </div>
            {:else}
              <span class="text-muted-foreground">—</span>
            {/if}
          </td>

          <td class={`${metricsStyles.tdMuted} text-right`}>
            {formatDurationMs(item.totalDurationMs)}
          </td>

          <td class={`${metricsStyles.td} text-right`}>
            {#if item.defectsCaused > 0}
              <span
                class="rounded bg-rose-500/15 px-1.5 py-0.5 font-semibold text-rose-600 dark:text-rose-400"
              >
                {item.defectsCaused}
              </span>
            {:else}
              <span class="text-muted-foreground">—</span>
            {/if}
          </td>

          <td class={metricsStyles.td}>
            {#if item.finalStatus === 'success'}
              <CheckCircle2 class="size-3.5 text-emerald-500" aria-label="Succeeded" />
            {:else if item.finalStatus === 'partial'}
              <AlertTriangle class="size-3.5 text-amber-500" aria-label="Partial" />
            {:else}
              <XCircle class="size-3.5 text-rose-500" aria-label="Failed" />
            {/if}
          </td>

          <td class={`${metricsStyles.tdMuted} text-right`} title={item.lastRunAt}>
            {formatRelativeAge(item.lastRunAt)}
          </td>
        </tr>
        {#if isExpanded}
          {#each item.runs as run, rIdx (run.id)}
            {@const isRetry = rIdx > 0 && item.runs[rIdx - 1]?.flowName === run.flowName}
            <tr
              class="cursor-pointer bg-muted/20 text-[10px] transition-colors hover:bg-muted/40"
              onclick={() => openWorkDrawer(item.key)}
            >
              <td class="border-b border-border/40 py-1 pl-9 pr-2.5 text-muted-foreground">
                <span class="inline-flex items-center gap-1.5">
                  <span
                    class="inline-block size-1.5 rounded-full"
                    style={`background: ${colorForSeriesKey(run.flowName)}`}
                  ></span>
                  <span class="font-medium text-foreground">{run.flowName}</span>
                  {#if isRetry}
                    <span
                      class="rounded bg-amber-500/15 px-1 text-[9px] font-semibold text-amber-600 dark:text-amber-400"
                    >
                      RETRY
                    </span>
                  {/if}
                  <span class="truncate">{run.branchName ?? run.id.slice(0, 8)}</span>
                </span>
              </td>
              <td class="border-b border-border/40 px-2.5 py-1 text-muted-foreground">
                {run.ownerType === 'team' ? 'Team' : 'Individual'} · {run.harness
                  ? formatHarnessLabel(run.harness)
                  : run.executorType}
              </td>
              <td class="border-b border-border/40 px-2.5 py-1 text-muted-foreground">
                {#if run.models.length > 0}
                  {run.models
                    .slice(0, 2)
                    .map((m) => shortModelName(m))
                    .join(', ')}{run.models.length > 2 ? ` +${run.models.length - 2}` : ''}
                {:else}
                  —
                {/if}
              </td>
              <td class="border-b border-border/40 px-2.5 py-1 text-right text-muted-foreground">
                {run.stepsTotal ? `${run.stepsCompleted ?? 0}/${run.stepsTotal}` : '—'}
              </td>
              <td
                class="border-b border-border/40 px-2.5 py-1 text-right text-sky-600 dark:text-sky-400"
              >
                {run.costUsd > 0 ? fmtCurrency(run.costUsd) : '—'}
              </td>
              <td class="border-b border-border/40 px-2.5 py-1 text-right">
                {#if run.locChurn > 0}
                  <span class={metricsStyles.diffAdd}>+{fmtCompact(run.linesAdded)}</span>
                  {' '}
                  <span class={metricsStyles.diffDel}>-{fmtCompact(run.linesDeleted)}</span>
                {:else}
                  <span class="text-muted-foreground">—</span>
                {/if}
              </td>
              <td class="border-b border-border/40 px-2.5 py-1 text-right text-muted-foreground">
                {formatDurationMs(run.durationMs)}
              </td>
              <td class="border-b border-border/40 px-2.5 py-1 text-right text-muted-foreground">
                {run.defectsCaused > 0 ? run.defectsCaused : '—'}
              </td>
              <td
                class={`border-b border-border/40 px-2.5 py-1 ${run.status === 'succeeded' ? 'text-emerald-600 dark:text-emerald-400' : run.status === 'failed' ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`}
              >
                {run.status}
              </td>
              <td
                class="border-b border-border/40 px-2.5 py-1 text-right text-muted-foreground"
                title={run.startedAt}
              >
                {run.startedAt.slice(5, 16).replace('T', ' ')}
              </td>
            </tr>
          {/each}
        {/if}
      {:else}
        <tr>
          <td colspan="10" class={`${metricsStyles.tdMuted} text-center`}>
            No work items match the current filter.
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<!-- Docked Bottom Status Bar -->
<div
  class={`${metricsStyles.bottomToolbar} justify-between font-mono text-[10px] text-muted-foreground`}
>
  <span>
    {filteredItems.length}{filteredItems.length !== workItems.length
      ? ` / ${workItems.length}`
      : ''}
    {filteredItems.length === 1 ? ' item' : ' items'}
    · {filteredItems.reduce((sum, i) => sum + i.runCount, 0)} runs
  </span>
  <span>
    Total spend: {fmtCurrency(filteredItems.reduce((sum, i) => sum + i.totalCostUsd, 0))}
  </span>
</div>

<WorkItemDetailDrawer
  item={selectedItem}
  {owner}
  {fromDate}
  {toDate}
  granularity={metrics.granularity}
  onClose={closeWorkDrawer}
/>
