// API -------------------------------------------------------------------------
export {
  AppShell,
  iconRailClass,
  railLinkVariants,
  topBarClass,
  type AppShellProps,
  type ShellAccountOption,
  type ShellSection,
  type ShellWorkspaceOption,
} from './app-shell/index.js'
export {
  ArtifactView,
  artifactItemVariants,
  filterPillVariants,
  markdownBodyClass,
  type ArtifactViewProps,
  type UiArtifactFile,
  type UiArtifactItem,
  type UiMarkdownBlock,
} from './artifacts/index.js'
export {
  AuthCard,
  authCardVariants,
  authErrorClass,
  authIdentityBoxClass,
  type AuthCardProps,
  type AuthCardUser,
} from './auth-card/index.js'
export {
  Inbox,
  inboxContainerClass,
  inboxDetailColumnClass,
  inboxDetailPaneClass,
  inboxFileTabVariants,
  inboxFilterPillVariants,
  inboxListPaneClass,
  inboxRowVariants,
  inboxToolbarClass,
  type InboxFilterMode,
  type InboxGroup,
  type InboxItem,
  type InboxProps,
  type InboxSortMode,
} from './inbox/index.js'
export {
  FileExplorerWidget,
  LogsWidget,
  WidgetSidebar,
  explorerRowVariants,
  widgetDockContainerClass,
  widgetHeaderClass,
  widgetSwitcherVariants,
  type FileExplorerNode,
  type FileExplorerWidgetProps,
  type LogsWidgetProps,
  type WidgetDefinition,
  type WidgetIconKind,
  type WidgetSidebarProps,
} from './widgets/index.js'
export {
  WORKSPACE_COLORS,
  WORKSPACE_ICONS,
  WorkspaceAppearanceDialog,
  WorkspaceIcon,
  resolveWorkspaceColorHex,
  resolveWorkspaceIconId,
  type WorkspaceColorId,
  type WorkspaceIconId,
} from './workspace-appearance/index.js'
export {
  ForgeIcon,
  parseRepoRemote,
  type GitForgeKind,
  type ParsedRepoRemote,
} from './repo-forge/index.js'
export { LandingPage, type LandingPageProps } from './landing/index.js'
