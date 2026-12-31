import type { CodingHarnessKind } from 'difflab-config'
import type { MuxBackend } from 'difflab-db'

// Types -----------------------------------------------------------------------
/** User preferences used to render tailored canonical global `HOOK.md` files. */
export type SetupHookRenderOptions = {
  readonly mux: MuxBackend
  readonly agent: CodingHarnessKind
  readonly session?: string
  readonly projectsDir?: string
  readonly maxConcurrency?: number
}

// API -------------------------------------------------------------------------
/** Render canonical `on-request-worktree/HOOK.md` tailored to the preferred mux and coding harness. */
export function renderWorktreeHook(options: SetupHookRenderOptions): string {
  const session = options.session?.trim() || 'difflab-flows'
  const projectsDir = options.projectsDir?.trim() || '~/.difflab/checkouts'
  const handler = `${options.mux}+${options.agent}`
  const muxInstructions =
    options.mux === 'herdr'
      ? [
          `1. Use Herdr in session \`${session}\` to keep isolated worktrees nested under the parent project workspace (\`${projectsDir}/<repo>\`).`,
          `2. Create the worktree without stealing focus: \`herdr --session ${session} worktree create --workspace <parentId> --branch <branch_name> --label <label> --no-focus\`.`,
          `3. Initialize \`.difflab\` in the new worktree (\`difflab init <workspace_key>\`) and launch \`${options.agent}\` with \`prompt\` when provided.`,
          `4. Inspect active tabs at any time with \`herdr session attach ${session}\`.`,
        ]
      : [
          `1. Create an isolated Git worktree under \`~/.difflab/worktrees/<workspace_key>/<repo_slug>/<branch_slug>\` from the parent checkout in \`${projectsDir}/<repo>\`.`,
          `2. Launch a detached tmux window named \`<repo_slug>/<label>\` in session \`${session}\` with \`remain-on-exit on\`.`,
          `3. Initialize \`.difflab\` in the new worktree (\`difflab init <workspace_key>\`) and launch \`${options.agent}\` with \`prompt\` when provided.`,
          `4. Inspect active windows at any time with \`tmux new-session -A -s ${session}\`.`,
        ]

  return renderCanonicalHook({
    name: 'on-request-worktree',
    category: 'preference',
    handler,
    trigger:
      'Invoked when a skill needs an isolated branch checkout and optional coding-agent launch.',
    requires: `${options.mux}, git, difflab, ${options.agent}`,
    receives:
      'workspace_key, repo_slug, source_root, base_ref, branch_name, branch_slug, label, prompt',
    returns: 'worktree_path, workspace_id, pane_id',
    instructions: muxInstructions,
  })
}

/** Render canonical `on-release-worktree/HOOK.md` tailored to the preferred mux. */
export function renderReleaseWorktreeHook(options: SetupHookRenderOptions): string {
  const session = options.session?.trim() || 'difflab-flows'
  const muxInstructions =
    options.mux === 'herdr'
      ? [
          `1. Confirm the target worktree is clean and not the active checkout before removing it.`,
          `2. Remove the temporary worktree in session \`${session}\`: \`herdr --session ${session} worktree remove --workspace <workspace_id>\` (fall back to \`git worktree remove <worktree_path>\` when not tracked by Herdr).`,
          `3. When \`merged\` is true and branch deletion is authorized, delete the merged local branch with \`git branch -d <branch_name>\`.`,
        ]
      : [
          `1. Confirm the target worktree is clean and not the active checkout before removing it.`,
          `2. Close any finished tmux window for \`<branch_name>\` in session \`${session}\` and remove the checkout with \`git worktree remove <worktree_path>\`.`,
          `3. When \`merged\` is true and branch deletion is authorized, delete the merged local branch with \`git branch -d <branch_name>\`.`,
        ]

  return renderCanonicalHook({
    name: 'on-release-worktree',
    category: 'preference',
    handler: options.mux,
    trigger:
      'Invoked after a dispatched slice or batch wave item finishes and cleanup is authorized.',
    requires: `${options.mux}, git`,
    receives: 'workspace_key, repo_slug, worktree_path, branch_name, workspace_id, merged',
    returns: 'removed, branch_deleted',
    instructions: muxInstructions,
  })
}

/** Render canonical `on-remote-delegation/HOOK.md` tailored to the preferred mux and coding harness. */
export function renderRemoteDelegationHook(options: SetupHookRenderOptions): string {
  const session = options.session?.trim() || 'difflab-flows'
  const handler = `difflab-sandbox (${options.mux}+${options.agent})`
  return renderCanonicalHook({
    name: 'on-remote-delegation',
    category: 'preference',
    handler,
    trigger:
      'Invoked when a skill delegates work with `--remote` to a local runner daemon or remote sandbox.',
    requires: `difflab, ${options.mux}, ${options.agent}`,
    receives: 'workspace_key, repo_origin, base_ref, branch_name, task_brief, prompt',
    returns: 'job_id, target_kind, status_url',
    instructions: [
      `1. Prefer local-first dispatch through \`difflab flow go <flow> --dispatch --mux ${options.mux} --agent ${options.agent}\` (session \`${session}\`) so connected local workstations claim work before falling back to remote sandboxes.`,
      `2. Pass \`--parent-flow-run-id <runId>\` when handing off \`autoreview\` or \`autoaddress\` from \`autospec\` so each flow records independent \`flow_runs\` metrics.`,
      `3. Monitor running local and remote sandboxes on \`/<owner>/sandboxes\` or via \`difflab sandbox status\`.`,
    ],
  })
}

/** Render canonical `on-batch-create/HOOK.md` with sensible Linear defaults and local fallback. */
export function renderBatchCreateHook(): string {
  return renderCanonicalHook({
    name: 'on-batch-create',
    category: 'preference',
    handler: 'linear',
    trigger:
      'Invoked during `difflab-batch new` and `difflab-batch update` to place strategic docs and map issue tracker sync.',
    requires: 'linear-mcp (optional; falls back to local-only)',
    receives: 'workspace_key, repo_slug, repo_root, batch_slug, mode, base_branch, doc_types',
    returns: 'artifacts_dir, tracker_project, issue_mapping',
    instructions: [
      '1. Store strategic batch documents (optional ADRs, architecture designs, or PRDs) under `docs/architecture/<batch_slug>/` when tracked in-repo, or `.difflab/batches/<batch_slug>/docs/` when the user requests minimal local planning.',
      '2. Default tracker sync to Linear via Linear MCP: resolve the active repository project (or create a new project when requested) and create one typed issue per wave item with `isBlockedBy` dependency relations after explicit user approval. Fall back cleanly to `tracker_project: none` when Linear MCP is unavailable or the user declines remote sync.',
      '3. Return the resolved `artifacts_dir`, `tracker_project`, and synced ticket keys and branch names to write into `BATCH.md`.',
    ],
  })
}

/** Render canonical `on-batch-go/HOOK.md` tailored to the preferred mux, agent, and concurrency limit. */
export function renderBatchGoHook(options: SetupHookRenderOptions): string {
  const session = options.session?.trim() || 'difflab-flows'
  const concurrency = options.maxConcurrency ?? 2
  const handler = `${options.mux}+${options.agent}`
  const inspectCmd =
    options.mux === 'herdr'
      ? `herdr session attach ${session}`
      : `tmux new-session -A -s ${session}`

  return renderCanonicalHook({
    name: 'on-batch-go',
    category: 'preference',
    handler,
    trigger:
      'Invoked during `difflab-batch go` to orchestrate wave execution across worktrees, subagents, or remote runners and surface live inspection views.',
    requires: `${options.mux}, ${options.agent}, difflab-hooks`,
    receives:
      'workspace_key, repo_slug, source_root, batch_path, mode, base_ref, wave, wave_items, concurrency, background, remote',
    returns: 'launched_items, inspection_hint, channel_kind',
    instructions: [
      `1. Respect the requested concurrency limit (default \`${concurrency}\`) and honor each item's \`Handoff\` gate (\`pr-open\` unlocks once upstream dependencies—including the Wave 0 plan/ADR root item—reach \`in_review\` with an open PR and pushed branch; \`merged\` waits until merged into \`base_ref\`).`,
      `2. When \`remote\` is true, delegate each eligible item through \`hooks invoke on-remote-delegation\`.`,
      `3. Otherwise provision one isolated checkout per parallel wave item through \`hooks invoke on-request-worktree\` (passing each item's branch, resolved base ref—\`origin/<upstream-branch>\` for stacked \`pr-open\` items or \`base_ref\` otherwise—PR target base, and handler prompt instructing the worker to delegate PR creation and updates to the \`/pr\` skill (\`pr draft\` / \`pr update\`) using the installed \`pull-request-description\` template + \`difflab-verify\` evidence reports stamped with the committed HEAD SHA rather than raw \`gh pr create --draft\`, and to report milestones, PR updates, plan deltas, and blockers back to the orchestrator via \`difflab-batch sync\`) so every running agent is inspectable live via \`${inspectCmd}\`.`,
      `4. When \`background\` is true (\`--bg\`), launch detached panes without stealing focus and return control immediately with the inspection command and \`BATCH.md\` plus \`logs.txt\` paths.`,
    ],
  })
}

/** Render canonical `on-batch-sync/HOOK.md` tailored to the preferred mux and coding harness. */
export function renderBatchSyncHook(options: SetupHookRenderOptions): string {
  const session = options.session?.trim() || 'difflab-flows'
  const handler = `${options.mux}+${options.agent}`
  const muxInstructions =
    options.mux === 'herdr'
      ? [
          `1. When \`direction\` is \`worker-to-orchestrator\`, locate the orchestrating worktree pane in Herdr session \`${session}\` (or the batch's recorded session) and deliver a concise \`difflab-batch sync\` handoff summarizing \`item_id\`, \`status\`, \`branch\`, \`commit_sha\`, \`pr_url\`, \`evidence_revision\`, \`pr_template_valid\`, \`summary\`, and any \`plan_delta\`.`,
          `2. When \`direction\` is \`orchestrator-to-workers\`, notify each active stacked worktree pane listed in \`stale_dependents\` inside Herdr session \`${session}\` with its updated \`upstream_branch\`, \`upstream_sha\`, \`plan_delta\`, and required \`sync_action\` (such as \`rebase-and-reverify\`, \`retarget-and-rebase\`, or \`refresh-evidence-and-pr\` to re-verify against the latest HEAD SHA and update the PR body with \`pull-request-description\`).`,
          `3. If any target pane is no longer running, record the pending sync action in \`logs.txt\` and return it in \`sync_actions\` so \`batch sync\` can handle fallback coordination cleanly.`,
        ]
      : [
          `1. When \`direction\` is \`worker-to-orchestrator\`, locate the orchestrating window in tmux session \`${session}\` and deliver a concise \`difflab-batch sync\` handoff summarizing \`item_id\`, \`status\`, \`branch\`, \`commit_sha\`, \`pr_url\`, \`evidence_revision\`, \`pr_template_valid\`, \`summary\`, and any \`plan_delta\`.`,
          `2. When \`direction\` is \`orchestrator-to-workers\`, notify each active stacked worktree window listed in \`stale_dependents\` inside tmux session \`${session}\` with its updated \`upstream_branch\`, \`upstream_sha\`, \`plan_delta\`, and required \`sync_action\` (such as \`rebase-and-reverify\`, \`retarget-and-rebase\`, or \`refresh-evidence-and-pr\` to re-verify against the latest HEAD SHA and update the PR body with \`pull-request-description\`).`,
          `3. If any target window is no longer running, record the pending sync action in \`logs.txt\` and return it in \`sync_actions\` so \`batch sync\` can handle fallback coordination cleanly.`,
        ]

  return renderCanonicalHook({
    name: 'on-batch-sync',
    category: 'preference',
    handler,
    trigger:
      'Invoked during `difflab-batch sync` to notify the orchestrating worktree of worker changes and coordinate plan updates or stacked PR synchronization across active agents.',
    requires: `${options.mux}, ${options.agent}, difflab-hooks`,
    receives:
      'workspace_key, repo_slug, source_root, batch_path, batch_slug, direction, item_id, branch, base_ref, commit_sha, status, pr_url, evidence_revision, pr_template_valid, summary, plan_delta, stale_dependents',
    returns: 'notified_targets, sync_actions, channel_kind',
    instructions: muxInstructions,
  })
}

// Helpers ---------------------------------------------------------------------
function renderCanonicalHook(input: {
  name: string
  category: 'preference' | 'event'
  handler: string
  trigger: string
  requires: string
  receives: string
  returns: string
  instructions: readonly string[]
}): string {
  return [
    '---',
    `name: '${input.name}'`,
    `category: '${input.category}'`,
    `handler: '${input.handler}'`,
    '---',
    '',
    `# ${input.name}`,
    '',
    '## Trigger',
    '',
    input.trigger,
    '',
    '## Action',
    '',
    `- Handler: \`${input.handler}\``,
    `- Requires: \`${input.requires}\``,
    `- Receives: \`${input.receives}\``,
    `- Returns: \`${input.returns}\``,
    '',
    '## Instructions',
    '',
    ...input.instructions,
    '',
  ].join('\n')
}
