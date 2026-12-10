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
  ArtifactHeader,
  AuthorFilterPills,
  artifactSortKey,
  artifactViewStyles,
  formatArtifactDate,
  groupArtifactItems,
  parseSlugDateIso,
  resolveSelectedArtifactId,
  type ArtifactInboxRow,
  type UiArtifactFile,
  type UiArtifactItem,
  type UiArtifactRepoDisplay,
  type UiMarkdownBlock,
} from './artifacts/index.js'
export {
  FileViewer,
  FileViewerService,
  FileViewerSkeleton,
  FileViewerTabs,
} from './file-viewer/index.js'
export { FlowDetail, FlowListItem } from './flows/index.js'
export { DifflabLogo } from './icons/index.js'
export { LandingPage, type LandingPageProps } from './landing/index.js'
export { PlanDetail, PlanListItem } from './plans/index.js'
export { ReviewDetail, ReviewListItem } from './reviews/index.js'
export { WorkspaceSettingsDialog } from './workspace-settings/index.js'
export {
  FileExplorerWidget,
  LogsWidget,
  widgetStyles,
  type FileExplorerNode,
  type FileExplorerWidgetProps,
  type LogsWidgetProps,
} from './widgets/index.js'
