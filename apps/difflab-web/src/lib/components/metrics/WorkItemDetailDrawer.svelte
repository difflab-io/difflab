<script lang="ts">
  import {
    AlertTriangle,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Copy,
    Download,
    ExternalLink,
    X,
    XCircle,
  } from 'lucide-svelte'
  import {
    buildModelSpendBreakdown,
    colorForSeriesKey,
    computeDiffBlocks,
    fmtCompact,
    fmtCurrency,
    fmtInt,
    formatDurationMs,
    formatHarnessLabel,
    shortModelName,
    type WorkItem,
  } from './charts.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    item: WorkItem | null
    owner: string
    fromDate: string
    toDate: string
    granularity: string
    onClose: () => void
  }

  let { item, owner, fromDate, toDate, granularity, onClose }: Props = $props()

  let expandedRunIds = $state<Record<string, boolean>>({})
  let copiedSummary = $state(false)

  $effect(() => {
    // Reset inline expansion whenever switching to a different work item
    if (item?.key) {
      expandedRunIds = {}
    }
  })

  const flowCostBreakdown = $derived.by(() => {
    if (!item) return []
    const byFlow = new Map<string, number>()
    for (const r of item.runs) {
      byFlow.set(r.flowName, (byFlow.get(r.flowName) ?? 0) + r.costUsd)
    }
    const total = Math.max(0.0001, item.totalCostUsd)
    return [...byFlow.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([flowName, costUsd]) => ({
        flowName,
        color: colorForSeriesKey(flowName),
        costUsd,
        pct: Math.min(100, (costUsd / total) * 100),
      }))
  })

  const modelRows = $derived(item ? buildModelSpendBreakdown(item.runs) : [])

  function toggleRun(id: string) {
    expandedRunIds = { ...expandedRunIds, [id]: !expandedRunIds[id] }
  }

  function copyMarkdownSummary() {
    if (!item || typeof navigator === 'undefined') return
    const chain = item.flowChain
      .map((s) => (s.count > 1 ? `${s.flowName} ×${s.count}` : s.flowName))
      .join(' → ')
    const lines = [
      `### ${item.displayRef}${item.title ? ` — ${item.title}` : ''}`,
      `- **Workspace:** ${item.workspaceKey} (${item.repoLabel})`,
      `- **Spend:** ${fmtCurrency(item.totalCostUsd)} across ${item.runCount} run(s) (${chain})`,
      `- **Code delta:** +${fmtInt(item.linesAdded)} / -${fmtInt(item.linesDeleted)} LOC · Duration: ${formatDurationMs(item.totalDurationMs)}`,
      item.prUrl ? `- **PR:** ${item.prUrl}` : null,
      item.issueRef ? `- **Issue:** https://linear.app/issue/${item.issueRef}` : null,
    ].filter(Boolean)
    void navigator.clipboard?.writeText(lines.join('\n'))
    copiedSummary = true
    setTimeout(() => {
      copiedSummary = false
    }, 1500)
  }

  function exportRunsCsv() {
    if (!item || typeof document === 'undefined') return
    const headers = [
      'run_id',
      'flow_name',
      'status',
      'executor',
      'started_at',
      'duration_ms',
      'cost_usd',
      'tokens',
      'lines_added',
      'lines_deleted',
      'pr_url',
      'issue_ref',
    ]
    const csvRows = [
      headers.join(','),
      ...item.runs.map((r) =>
        [
          r.id,
          r.flowName,
          r.status,
          r.executorType,
          r.startedAt,
          r.durationMs,
          r.costUsd.toFixed(4),
          r.tokens,
          r.linesAdded,
          r.linesDeleted,
          r.prUrl ?? '',
          r.issueRef ?? '',
        ]
          .map((v) => `"${String(v).replaceAll('"', '""')}"`)
          .join(','),
      ),
    ]
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `difflab-work-${item.displayRef.replace(/[^a-zA-Z0-9._-]/g, '_')}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }
</script>

{#if item}
  {@const diff = computeDiffBlocks(item.linesAdded, item.linesDeleted, 5)}
  <div
    class="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
    role="dialog"
    aria-modal="true"
    aria-label={`Work item ${item.displayRef}`}
    tabindex="-1"
    onclick={(e) => {
      if (e.target === e.currentTarget) onClose()
    }}
    onkeydown={(e) => {
      if (e.key === 'Escape') onClose()
    }}
  >
    <div class="flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl">
      <!-- Header -->
      <div class="flex flex-col gap-2 border-b border-border px-4 py-3">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-mono text-sm font-semibold text-foreground">{item.displayRef}</span>
              {#if item.isOutlier}
                <span
                  class="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-600 dark:text-rose-400"
                >
                  OUTLIER
                </span>
              {/if}
              {#if item.isBug}
                <span
                  class="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-400"
                >
                  BUG
                </span>
              {/if}
              {#if item.hasImportedRuns}
                <span
                  class="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
                >
                  IMPORTED · {item.importedFrom ?? 'legacy'}
                </span>
              {/if}
            </div>
            {#if item.title}
              <p class="mt-0.5 text-xs font-medium text-foreground">{item.title}</p>
            {/if}
          </div>

          <div class="flex items-center gap-1">
            {#if item.issueRef}
              <a
                href={`https://linear.app/issue/${encodeURIComponent(item.issueRef)}`}
                target="_blank"
                rel="noreferrer"
                class="inline-flex h-7 items-center gap-1 rounded border border-border bg-background px-2 font-mono text-[10px] text-foreground hover:bg-accent"
              >
                Linear
                <ExternalLink class="size-2.5 text-muted-foreground" />
              </a>
            {/if}
            {#if item.prUrl}
              <a
                href={item.prUrl}
                target="_blank"
                rel="noreferrer"
                class="inline-flex h-7 items-center gap-1 rounded border border-border bg-background px-2 font-mono text-[10px] text-foreground hover:bg-accent"
              >
                PR #{item.prNumber}
                <ExternalLink class="size-2.5 text-muted-foreground" />
              </a>
            {/if}
            <button
              type="button"
              aria-label="Close work item detail"
              class="inline-flex size-7 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
              onclick={onClose}
            >
              <X class="size-3.5" />
            </button>
          </div>
        </div>

        <!-- Summary chips -->
        <div class="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <span class="font-semibold text-sky-600 dark:text-sky-400">
            {item.totalCostUsd > 0 ? fmtCurrency(item.totalCostUsd) : '$0'}
          </span>
          <span class="text-muted-foreground">·</span>
          <span class="text-foreground">
            {item.runCount} run{item.runCount === 1 ? '' : 's'}
            {#if item.retryCount > 0}
              <span class="text-amber-600 dark:text-amber-400">({item.retryCount} retry)</span>
            {/if}
          </span>
          <span class="text-muted-foreground">·</span>
          {#if item.locChurn > 0}
            <span class="inline-flex items-center gap-1">
              <span class={metricsStyles.diffAdd}>+{fmtInt(item.linesAdded)}</span>
              <span class={metricsStyles.diffDel}>-{fmtInt(item.linesDeleted)}</span>
              <span class={metricsStyles.diffBlocks} aria-hidden="true">
                {#each Array(diff.green) as _, i (`wdg-${i}`)}
                  <span class={metricsStyles.diffBlockAdd}></span>
                {/each}
                {#each Array(diff.red) as _, i (`wdr-${i}`)}
                  <span class={metricsStyles.diffBlockDel}></span>
                {/each}
              </span>
            </span>
          {:else}
            <span class="text-muted-foreground">0 LOC</span>
          {/if}
          <span class="text-muted-foreground">·</span>
          <a
            href={`/${encodeURIComponent(owner)}/${encodeURIComponent(item.workspaceKey)}/metrics?granularity=${granularity}&from=${fromDate}&to=${toDate}`}
            class="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
          >
            <span
              class="inline-block size-2 rounded-full"
              style={`background: ${item.workspaceColor}`}
            ></span>
            {item.workspaceKey}
          </a>
        </div>
      </div>

      <!-- Body -->
      <div class="flex flex-1 flex-col gap-3.5 overflow-y-auto p-4 font-mono text-[11px]">
        <!-- Section 1: Vertical Flow Chain Timeline -->
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Flow Chain Timeline ({item.runs.length})
            </span>
            <span class="text-[10px] text-muted-foreground">Click run to expand</span>
          </div>

          <div class="relative flex flex-col gap-1.5 border-l border-border pl-3">
            {#each item.runs as run, idx (run.id)}
              {@const isRetry = idx > 0 && item.runs[idx - 1]?.flowName === run.flowName}
              {@const isExpanded = Boolean(expandedRunIds[run.id])}
              <div class="relative rounded-md border border-border bg-muted/20">
                <span
                  class="absolute -left-[17px] top-3 size-2 rounded-full border border-card"
                  style={`background: ${colorForSeriesKey(run.flowName)}`}
                ></span>
                <button
                  type="button"
                  class="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left hover:bg-muted/40"
                  onclick={() => toggleRun(run.id)}
                >
                  <div class="flex min-w-0 items-center gap-1.5">
                    {#if isExpanded}
                      <ChevronDown class="size-3 shrink-0 text-muted-foreground" />
                    {:else}
                      <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                    {/if}
                    <span class="text-[10px] text-muted-foreground">
                      {run.startedAt.slice(5, 16).replace('T', ' ')}
                    </span>
                    <span class="font-semibold text-foreground">{run.flowName}</span>
                    {#if run.importedFrom}
                      <span
                        class="rounded border border-border/70 bg-muted/60 px-1 py-0.25 text-[9px] font-medium uppercase text-muted-foreground"
                        title={run.compatibilityNotes.join(' · ') ||
                          `Imported from ${run.importedFrom}`}
                      >
                        {run.importedFrom}
                      </span>
                    {/if}
                    {#if isRetry}
                      <span
                        class="rounded bg-amber-500/15 px-1 py-0.25 text-[9px] font-semibold text-amber-600 dark:text-amber-400"
                      >
                        RETRY
                      </span>
                    {/if}
                  </div>
                  <div class="flex shrink-0 items-center gap-2">
                    <span class="text-sky-600 dark:text-sky-400">
                      {run.costUsd > 0 ? fmtCurrency(run.costUsd) : '—'}
                    </span>
                    <span class="text-muted-foreground">{formatDurationMs(run.durationMs)}</span>
                    {#if run.status === 'succeeded'}
                      <CheckCircle2 class="size-3.5 text-emerald-500" />
                    {:else if run.status === 'failed'}
                      <XCircle class="size-3.5 text-rose-500" />
                    {:else}
                      <AlertTriangle class="size-3.5 text-amber-500" />
                    {/if}
                  </div>
                </button>

                {#if isExpanded}
                  <div
                    class="flex flex-col gap-1.5 border-t border-border/60 bg-background/50 px-2.5 py-2 text-[10px]"
                  >
                    <div class="flex flex-wrap justify-between gap-2 text-muted-foreground">
                      <span
                        >Owner: <span class="text-foreground"
                          >{run.ownerType === 'team'
                            ? 'Team (Autonomous)'
                            : 'Individual (Steered)'}</span
                        ></span
                      >
                      <span
                        >Executor: <span class="text-foreground"
                          >{run.executorType} ({run.executorId})</span
                        ></span
                      >
                      <span
                        >Tokens: <span class="text-foreground"
                          >{run.tokens > 0 ? fmtCompact(run.tokens) : '—'}</span
                        ></span
                      >
                    </div>
                    {#if run.branchName}
                      <div class="truncate text-muted-foreground">
                        Branch: <span class="text-foreground">{run.branchName}</span>
                      </div>
                    {/if}
                    {#if run.importedFrom}
                      <div
                        class="rounded border border-border/60 bg-muted/30 px-2 py-1 text-muted-foreground"
                      >
                        <div class="font-semibold text-foreground">
                          Imported from {run.importedFrom}
                          {#if run.legacySourcePath}
                            <span class="font-normal text-muted-foreground"
                              >· {run.legacySourcePath}</span
                            >
                          {/if}
                        </div>
                        {#if run.compatibilityNotes.length > 0}
                          <div class="mt-0.5 text-[9px]">
                            {run.compatibilityNotes.join(' · ')}
                          </div>
                        {/if}
                      </div>
                    {/if}
                    {#if run.stepsTotal && run.stepsTotal > 0}
                      {@const comp = run.stepsCompleted ?? 0}
                      <div class="flex items-center gap-2">
                        <span class="text-muted-foreground">Steps {comp}/{run.stepsTotal}</span>
                        <div class="flex flex-1 gap-0.5">
                          {#each Array(run.stepsTotal) as _, sIdx (`es-${sIdx}`)}
                            <div
                              class={`h-1.5 flex-1 rounded-[1px] ${sIdx < comp ? 'bg-emerald-500' : sIdx === comp && comp < run.stepsTotal ? 'bg-rose-500' : 'bg-muted-foreground/20'}`}
                            ></div>
                          {/each}
                        </div>
                      </div>
                    {/if}
                    {#if run.modelUsage.length > 0}
                      <div class="flex flex-col gap-1">
                        {#each run.modelUsage as u (u.id)}
                          <div
                            class="flex items-center justify-between gap-2 rounded bg-muted/40 px-1.5 py-0.5"
                          >
                            <span class="inline-flex items-center gap-1.5">
                              {#if u.harness}
                                <span class="text-muted-foreground"
                                  >{formatHarnessLabel(u.harness)}</span
                                >
                              {/if}
                              <span
                                class="rounded bg-sky-500/15 px-1 text-sky-600 dark:text-sky-400"
                              >
                                {shortModelName(u.model)}
                              </span>
                            </span>
                            <span class="text-muted-foreground tabular-nums">
                              {fmtCompact(u.tokensInput + u.tokensOutput + u.tokensCached)} tok ·
                              <span class="text-foreground"
                                >{fmtCurrency(u.costUsdMicros / 1_000_000)}</span
                              >
                            </span>
                          </div>
                        {/each}
                      </div>
                    {:else if run.models.length > 0}
                      <div class="flex flex-wrap gap-1">
                        {#each run.models as model (model)}
                          <span
                            class="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-600 dark:text-sky-400"
                          >
                            {shortModelName(model)}
                          </span>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}
              </div>
            {/each}

            {#if item.prUrl}
              <div class="pt-0.5 text-[10px] text-muted-foreground">
                └─ PR #{item.prNumber}
                {item.prMerged ? 'merged ✓' : 'open / unmerged'}
              </div>
            {/if}
          </div>
        </div>

        <!-- Section 2: Cost Breakdown by Flow -->
        {#if item.totalCostUsd > 0 && flowCostBreakdown.length > 0}
          <div class="flex flex-col gap-1.5 rounded-md border border-border p-2.5">
            <span class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Cost Breakdown by Flow
            </span>
            {#each flowCostBreakdown as row (row.flowName)}
              <div class="grid grid-cols-[84px_1fr_80px] items-center gap-2 text-[10px]">
                <span class="truncate text-foreground">{row.flowName}</span>
                <div class="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    class="h-full rounded-full"
                    style={`width: ${Math.max(3, Math.round(row.pct))}%; background: ${row.color}`}
                  ></div>
                </div>
                <span class="text-right text-muted-foreground tabular-nums">
                  {fmtCurrency(row.costUsd)} ({row.pct.toFixed(0)}%)
                </span>
              </div>
            {/each}
          </div>
        {/if}

        <!-- Section 3: Model Usage -->
        {#if modelRows.length > 0}
          <div class="flex flex-col gap-1.5 rounded-md border border-border p-2.5">
            <span class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Model Usage
            </span>
            <table class="w-full font-mono text-[10px] tabular-nums">
              <thead>
                <tr class="text-muted-foreground">
                  <th class="pb-1 text-left font-medium">Model</th>
                  <th class="pb-1 text-right font-medium">Tokens</th>
                  <th class="pb-1 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody>
                {#each modelRows as m (m.model)}
                  <tr>
                    <td class="py-0.5 text-foreground">{m.model}</td>
                    <td class="py-0.5 text-right text-muted-foreground">
                      {m.tokens > 0 ? fmtCompact(m.tokens) : '—'}
                    </td>
                    <td class="py-0.5 text-right text-sky-600 dark:text-sky-400">
                      {m.costUsd > 0 ? fmtCurrency(m.costUsd) : '—'}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </div>

      <!-- Footer actions -->
      <div
        class="flex items-center justify-between gap-2 border-t border-border bg-muted/20 px-4 py-2.5"
      >
        <button
          type="button"
          class="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded border border-border bg-background px-2.5 font-mono text-[10px] font-medium text-foreground hover:bg-accent"
          onclick={exportRunsCsv}
        >
          <Download class="size-3 text-muted-foreground" />
          Export runs (CSV)
        </button>
        <button
          type="button"
          class="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded border border-border bg-background px-2.5 font-mono text-[10px] font-medium text-foreground hover:bg-accent"
          onclick={copyMarkdownSummary}
        >
          {#if copiedSummary}
            <Check class="size-3 text-emerald-500" />
            Copied summary
          {:else}
            <Copy class="size-3 text-muted-foreground" />
            Copy summary
          {/if}
        </button>
      </div>
    </div>
  </div>
{/if}
