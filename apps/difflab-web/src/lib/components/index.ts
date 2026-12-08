// API -------------------------------------------------------------------------
export {
  AppShell,
  appShellStyles,
  type AppShellProps,
  type ShellAccountOption,
  type ShellRepositoryOption,
  type ShellSection,
  type ShellWorkspaceOption,
} from './app-shell/index.js'
export {
  ArtifactDetail,
  ArtifactInboxLayout,
  artifactSortKey,
  artifactViewStyles,
  formatArtifactDate,
  parseSlugDateIso,
  type ArtifactDetailProps,
  type ArtifactInboxLayoutProps,
  type UiArtifactFile,
  type UiArtifactItem,
  type UiMarkdownBlock,
} from './artifacts/index.js'
export { DifflabLogo } from './icons/index.js'
export { LandingPage, type LandingPageProps } from './landing/index.js'
export { WorkspaceSettingsDialog } from './workspace-settings/index.js'
export {
  FileExplorerWidget,
  LogsWidget,
  WidgetSidebar,
  widgetStyles,
  type FileExplorerNode,
  type FileExplorerWidgetProps,
  type LogsWidgetProps,
  type WidgetDefinition,
  type WidgetIconKind,
  type WidgetSidebarProps,
} from './widgets/index.js'
