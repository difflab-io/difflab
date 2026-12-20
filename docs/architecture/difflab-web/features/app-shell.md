# App Shell

## Overview

`AppShell` provides the persistent application frame for every authenticated and local Difflab web route. It pairs a collapsed-only icon navigation rail (`Plans`, `Reviews`, `Flows`, `Metrics`, `Webhooks`, `Sandboxes`, `Profile`) with a compact top breadcrumb bar (`owner > workspace > repo`), scope switchers, optional topbar slots, and theme controls.

## Design

### Layout

```text
+----+------------------------------------------------------------------+
| DL | [Account v] > [Workspace v] > [Repo v]  [topbarCenter] [Actions] |
| -- +------------------------------------------------------------------+
| [] |                                                                  |
| <> | Main Route Content (`children`)                                  |
| oo | (full-height locked when `flush={true}`, padded scroll default)  |
| || |                                                                  |
| [] |                                                                  |
+----+------------------------------------------------------------------+
```

### Behavior

- **Default:** Highlights `activeSection` in the left rail and displays the active `owner`, `workspaceKey`, and `repoSlug` breadcrumb.
- **Interaction:** Switching accounts, workspaces, or repositories navigates to the matching scoped route while preserving the current section.
- **Loading, empty, and error:** Optional workspace and repository switchers collapse gracefully when no options are supplied; `mode="local"` shows a read-only local indicator instead of cloud account switching.
- **Accessibility:** Rail navigation links carry explicit labels and `aria-current="page"`; dropdown switchers and theme toggle use Helical UI keyboard-accessible controls.

## Implementation

### Public API

Exported from `src/lib/components/app-shell/index.ts`:

```ts
export type ShellSection =
  'home' | 'plans' | 'flows' | 'reviews' | 'webhooks' | 'sandboxes' | 'metrics' | 'profile'

export type ShellAccountOption = {
  readonly slug: string
  readonly name: string
  readonly kind: 'personal' | 'org'
  readonly defaultWorkspaceKey?: string | null
}

export type ShellWorkspaceOption = {
  readonly key: string
  readonly name: string
  readonly visibility: 'private' | 'public'
  readonly icon?: string | null
  readonly color?: string | null
}

export type ShellRepositoryOption = {
  readonly slug: string
  readonly remoteUrl?: string | null
}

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
```

- **`AppShell`** — Root shell layout component accepting `AppShellProps`.
- **`appShellStyles`** — Component-scoped style tokens (`src/lib/components/app-shell/styles.ts`).

### State and Data Flow

`AppShell` is stateless with respect to domain data; route layouts supply `accounts`, `workspaces`, `repositories`, and active scope props from server loaders. Feature routes inject contextual topbar controls (such as `MetricsTopbarControls`) via `topbarCenter` and `topbarActions` snippets.

### Styling and Responsiveness

Uses a fixed `h-10` topbar and collapsed icon-only left rail backed by Helical UI sidebar and theme tokens. Setting `flush={true}` locks the content area to viewport height (`overflow-hidden`) for split inbox and analytics views.

### Maintainer Notes

- Reserve the `shell` name strictly for `AppShell`; feature containers should use `page` or layout components such as `AnalyticsLayout`.
