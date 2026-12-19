import type { CodingHarnessKind } from 'difflab-config'
import type { MuxBackend } from 'difflab-db'
import autoaddressFlow from '../../flows/autoaddress.md' with { type: 'text' }
import autoreviewFlow from '../../flows/autoreview.md' with { type: 'text' }

// Constants -------------------------------------------------------------------
/** Bundled default flow definitions installed into `$DIFFLAB_HOME/flows/`. */
export const BUNDLED_DEFAULT_FLOWS: Record<'autoreview' | 'autoaddress', string> = {
  autoreview: autoreviewFlow,
  autoaddress: autoaddressFlow,
}

/** Ordered list of bundled default flow names. */
export const DEFAULT_FLOW_NAMES = ['autoreview', 'autoaddress'] as const

// Types -----------------------------------------------------------------------
/** User preferences used to render tailored global `HOOK.md` files. */
export type SetupHookRenderOptions = {
  readonly mux: MuxBackend
  readonly agent: CodingHarnessKind
  readonly session?: string
  readonly projectsDir?: string
}

// API -------------------------------------------------------------------------
/** Render the `on-request-worktree/HOOK.md` hook tailored to the user's preferred mux and coding harness. */
export function renderWorktreeHook(options: SetupHookRenderOptions): string {
  const session = options.session?.trim() || 'difflab-flows'
  const projectsDir = options.projectsDir?.trim() || '~/.difflab/checkouts'
  const muxInstructions =
    options.mux === 'herdr'
      ? [
          `- Use Herdr in session \`${session}\` to keep flow worktrees nested under the parent project workspace (\`${projectsDir}/<repo>\`).`,
          `- Create the worktree with \`herdr --session ${session} worktree create --workspace <parentId> --branch <branch> --label <label> --no-focus\`.`,
          `- Inspect active tabs at any time with \`herdr session attach ${session}\`.`,
        ]
      : [
          `- Create an isolated Git worktree under \`~/.difflab/worktrees/<repo>/<label>\` from the parent checkout in \`${projectsDir}/<repo>\`.`,
          `- Launch a detached tmux window named \`<repo>/<label>\` in session \`${session}\` with \`remain-on-exit on\`.`,
          `- Inspect active windows at any time with \`tmux new-session -A -s ${session}\`.`,
        ]

  return [
    '# Hook: on-request-worktree',
    '',
    `- **Mux:** \`${options.mux}\``,
    `- **Agent:** \`${options.agent}\``,
    `- **Session:** \`${session}\``,
    `- **Projects Directory:** \`${projectsDir}\``,
    '',
    '## Instructions',
    '',
    ...muxInstructions,
    `- Invoke the configured coding harness (\`${options.agent}\`) via \`difflab sandbox run-harness\` when launching automated flow runs.`,
    '',
  ].join('\n')
}

/** Render the `on-remote-delegation/HOOK.md` hook tailored to the user's preferred mux and coding harness. */
export function renderRemoteDelegationHook(options: SetupHookRenderOptions): string {
  const session = options.session?.trim() || 'difflab-flows'
  return [
    '# Hook: on-remote-delegation',
    '',
    `- **Mux:** \`${options.mux}\``,
    `- **Agent:** \`${options.agent}\``,
    `- **Session:** \`${session}\``,
    '',
    '## Instructions',
    '',
    `- Prefer local-first dispatch through \`difflab flow go <flow> --dispatch --mux ${options.mux} --agent ${options.agent}\` so connected local workstations claim work before falling back to remote sandboxes.`,
    `- Pass \`--parent-flow-run-id <runId>\` when handing off \`autoreview\` or \`autoaddress\` from \`autospec\` so each flow records independent \`flow_runs\` metrics.`,
    `- Monitor running local and remote sandboxes on \`/<owner>/sandboxes\` or via \`difflab sandbox status\`.`,
    '',
  ].join('\n')
}
