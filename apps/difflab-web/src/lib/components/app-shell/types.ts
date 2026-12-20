import type { Snippet } from 'svelte'

// Types -----------------------------------------------------------------------
/** Navigation section active in the minimal Difflab read-only shell. */
export type ShellSection =
  'home' | 'plans' | 'flows' | 'reviews' | 'webhooks' | 'sandboxes' | 'metrics' | 'profile'

/** Minimal account/organization option rendered in the cloud account switcher. */
export type ShellAccountOption = {
  readonly slug: string
  readonly name: string
  readonly kind: 'personal' | 'org'
  readonly defaultWorkspaceKey?: string | null
}

/** Minimal workspace option rendered in the workspace switcher. */
export type ShellWorkspaceOption = {
  readonly key: string
  readonly name: string
  readonly visibility: 'private' | 'public'
  readonly icon?: string | null
  readonly color?: string | null
}

/** Minimal repository option rendered in the repository breadcrumb switcher. */
export type ShellRepositoryOption = {
  readonly slug: string
  readonly remoteUrl?: string | null
}

/** Props for `AppShell`. */
export type AppShellProps = {
  readonly mode: 'local' | 'cloud'
  readonly owner: string
  readonly workspaceKey?: string | null
  readonly workspaceName?: string | null
  readonly workspaceIcon?: string | null
  readonly workspaceColor?: string | null
  readonly repoSlug?: string | null
  readonly repoRemoteUrl?: string | null
  readonly repositories?: ShellRepositoryOption[]
  readonly visibility?: 'private' | 'public' | null
  readonly activeSection: ShellSection
  readonly accounts?: ShellAccountOption[]
  readonly workspaces?: ShellWorkspaceOption[]
  readonly userLabel?: string | null
  readonly flush?: boolean
  readonly topbarCenter?: Snippet
  readonly topbarActions?: Snippet
  readonly children: Snippet
}
