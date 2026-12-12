<script lang="ts">
  import { Badge } from '@cloudvoyant/helical-svelte'
  import { Check, Copy, ExternalLink, X } from 'lucide-svelte'
  import {
    computeDiffBlocks,
    fmtCompact,
    fmtCurrency,
    fmtInt,
    formatDurationMs,
    shortModelName,
    type EnrichedFlowRun,
  } from './charts.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    run: EnrichedFlowRun | null
    owner: string
    fromDate: string
    toDate: string
    granularity: string
    onClose: () => void
  }

  let { run, owner, fromDate, toDate, granularity, onClose }: Props = $props()

  let copied = $state(false)

  function copyPermalink() {
    if (!run || typeof window === 'undefined') return
    const url = new URL(window.location.href)
    url.searchParams.set('tab', 'analytics')
    url.searchParams.set('slice', 'flow')
    url.searchParams.set('run', run.id)
    void navigator.clipboard?.writeText(url.toString())
    copied = true
    setTimeout(() => {
      copied = false
    }, 1500)
  }

  function outcomeLabel(outcome: EnrichedFlowRun['outcome']): { text: string; cls: string } {
    if (outcome === 'clean') {
      return { text: 'Merged clean', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' }
    }
    if (outcome === 'defect') {
      return { text: 'Merged w/ defect', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' }
    }
    if (outcome === 'failed') {
      return { text: 'Failed', cls: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' }
    }
    return { text: 'Completed (no PR)', cls: 'bg-muted text-muted-foreground' }
  }
</script>

{#if run}
  {@const badge = outcomeLabel(run.outcome)}
  {@const diff = computeDiffBlocks(run.linesAdded, run.linesDeleted, 5)}
  <div
    class="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
    role="dialog"
    aria-modal="true"
    aria-label={`Run detail ${run.id}`}
    tabindex="-1"
    onclick={(e) => {
      if (e.target === e.currentTarget) onClose()
    }}
    onkeydown={(e) => {
      if (e.key === 'Escape') onClose()
    }}
  >
    <div class="flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl">
      <!-- Drawer Header -->
      <div class="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-mono text-sm font-semibold text-foreground">{run.flowName}</span>
            <span class={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badge.cls}`}>
              {badge.text}
            </span>
            <Badge variant="outline">
              <span class="font-mono text-[10px]">{run.executorType}</span>
            </Badge>
          </div>
          <p class="mt-1 truncate font-mono text-[10px] text-muted-foreground" title={run.id}>
            {run.id}
          </p>
        </div>

        <div class="flex items-center gap-1">
          <button
            type="button"
            class="inline-flex h-7 items-center gap-1 rounded border border-border bg-background px-2 font-mono text-[10px] text-foreground hover:bg-accent"
            onclick={copyPermalink}
          >
            {#if copied}
              <Check class="size-3 text-emerald-500" />
              Copied
            {:else}
              <Copy class="size-3 text-muted-foreground" />
              Link
            {/if}
          </button>
          <button
            type="button"
            aria-label="Close run detail"
            class="inline-flex size-7 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
            onclick={onClose}
          >
            <X class="size-3.5" />
          </button>
        </div>
      </div>

      <!-- Drawer Body -->
      <div class="flex flex-1 flex-col gap-3 overflow-y-auto p-4 font-mono text-[11px]">
        <!-- Scope & Timing -->
        <div class="grid grid-cols-2 gap-2 rounded-md border border-border bg-muted/20 p-2.5">
          <div>
            <div class="text-[10px] uppercase tracking-wider text-muted-foreground">Workspace</div>
            <a
              href={`/${encodeURIComponent(owner)}/${encodeURIComponent(run.workspaceKey)}/metrics?granularity=${granularity}&from=${fromDate}&to=${toDate}`}
              class="mt-0.5 inline-flex items-center gap-1.5 font-semibold text-foreground hover:underline"
            >
              <span
                class="inline-block size-2 rounded-full"
                style={`background: ${run.workspaceColor}`}
              ></span>
              {run.workspaceKey}
            </a>
          </div>
          <div>
            <div class="text-[10px] uppercase tracking-wider text-muted-foreground">Repository</div>
            <div class="mt-0.5 truncate text-foreground" title={run.repoLabel}>{run.repoLabel}</div>
          </div>
          <div>
            <div class="text-[10px] uppercase tracking-wider text-muted-foreground">Started</div>
            <div class="mt-0.5 text-foreground">{run.startedAt.replace('T', ' ').slice(0, 19)}Z</div>
          </div>
          <div>
            <div class="text-[10px] uppercase tracking-wider text-muted-foreground">Duration</div>
            <div class="mt-0.5 text-foreground">{formatDurationMs(run.durationMs)}</div>
          </div>
          {#if run.branchName}
            <div class="col-span-2">
              <div class="text-[10px] uppercase tracking-wider text-muted-foreground">Branch</div>
              <div class="mt-0.5 truncate text-foreground" title={run.branchName}>
                {run.branchName}
              </div>
            </div>
          {/if}
        </div>

        <!-- Attribution & Links -->
        <div class="flex flex-col gap-1.5 rounded-md border border-border p-2.5">
          <div class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Attribution &amp; Links
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-muted-foreground">Pull Request</span>
            {#if run.prUrl}
              <a
                href={run.prUrl}
                target="_blank"
                rel="noreferrer"
                class="inline-flex min-w-0 items-center gap-1 truncate font-sans text-xs font-medium text-foreground hover:underline"
              >
                <span class="truncate">{run.prTitle ?? `#${run.prNumber}`}</span>
                <ExternalLink class="size-3 shrink-0 text-muted-foreground" />
              </a>
            {:else}
              <span class="text-muted-foreground">No PR linked</span>
            {/if}
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-muted-foreground">Issue Ticket</span>
            {#if run.issueRef}
              <a
                href={`https://linear.app/issue/${encodeURIComponent(run.issueRef)}`}
                target="_blank"
                rel="noreferrer"
                class="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-semibold text-foreground hover:underline"
              >
                {run.issueRef}
                <ExternalLink class="size-2.5 text-muted-foreground" />
              </a>
            {:else}
              <span class="text-muted-foreground">—</span>
            {/if}
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-muted-foreground">Executor / Attributed</span>
            <span class="text-foreground">
              {run.executorType} ({run.executorId})
              {#if run.attributedUserId && run.attributedUserId !== run.executorId}
                · attr: {run.attributedUserId}
              {/if}
            </span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-muted-foreground">Defects / Bugs</span>
            <span
              class={run.defectsCaused > 0
                ? 'font-semibold text-rose-600 dark:text-rose-400'
                : 'text-muted-foreground'}
            >
              {run.defectsCaused} attributed · {run.bugsTracked} tracked
            </span>
          </div>
        </div>

        <!-- Steps Progress Strip -->
        {#if run.stepsTotal !== null && run.stepsTotal > 0}
          {@const completed = run.stepsCompleted ?? 0}
          <div class="flex flex-col gap-1.5 rounded-md border border-border p-2.5">
            <div class="flex items-center justify-between">
              <span class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Steps Progress
              </span>
              <span class="text-foreground">
                {completed} / {run.stepsTotal}
                {#if completed < run.stepsTotal}
                  <span class="text-rose-600 dark:text-rose-400">
                    (stopped at step {completed + 1})
                  </span>
                {/if}
              </span>
            </div>
            <div class="flex gap-1">
              {#each Array(run.stepsTotal) as _, idx (`step-${idx}`)}
                {@const stepNum = idx + 1}
                {@const isDone = stepNum <= completed}
                {@const isStopped = stepNum === completed + 1 && completed < run.stepsTotal}
                <div
                  class={`h-2 flex-1 rounded-[2px] ${
                    isDone
                      ? 'bg-emerald-500'
                      : isStopped
                        ? 'bg-rose-500'
                        : 'bg-muted-foreground/20'
                  }`}
                  title={`Step ${stepNum}: ${isDone ? 'completed' : isStopped ? 'dropped/failed' : 'not reached'}`}
                ></div>
              {/each}
            </div>
          </div>
        {/if}

        <!-- Code Diff -->
        <div class="flex items-center justify-between rounded-md border border-border p-2.5">
          <span class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Code Delta
          </span>
          {#if run.locChurn > 0}
            <div class="inline-flex items-center gap-2">
              <span class={metricsStyles.diffAdd}>+{fmtInt(run.linesAdded)}</span>
              <span class={metricsStyles.diffDel}>-{fmtInt(run.linesDeleted)}</span>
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
            <span class="text-muted-foreground">No PR diff stats</span>
          {/if}
        </div>

        <!-- Cost & Model Usage -->
        <div class="flex flex-col gap-1.5 rounded-md border border-border p-2.5">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Cost &amp; Tokens
            </span>
            <span class="font-semibold text-sky-600 dark:text-sky-400">
              {run.costUsd > 0 ? fmtCurrency(run.costUsd) : '—'}
            </span>
          </div>
          <div class="grid grid-cols-3 gap-1.5 text-[10px]">
            <div class="rounded bg-muted/30 px-2 py-1">
              <div class="text-muted-foreground">Input</div>
              <div class="text-foreground">{fmtCompact(run.tokensInput)}</div>
            </div>
            <div class="rounded bg-muted/30 px-2 py-1">
              <div class="text-muted-foreground">Output</div>
              <div class="text-foreground">{fmtCompact(run.tokensOutput)}</div>
            </div>
            <div class="rounded bg-muted/30 px-2 py-1">
              <div class="text-muted-foreground">Cached</div>
              <div class="text-foreground">{fmtCompact(run.tokensCached)}</div>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1 pt-0.5">
            {#if run.harness}
              <span class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                harness: {run.harness}
              </span>
            {/if}
            {#each run.models as model (model)}
              <span class="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-400">
                {shortModelName(model)}
              </span>
            {:else}
              <span class="text-[10px] text-muted-foreground">No model usage captured</span>
            {/each}
          </div>
        </div>
      </div>
    </div>
  </div>
{/if}
