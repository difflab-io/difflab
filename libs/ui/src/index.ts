// API -------------------------------------------------------------------------
export {
  AuthCard,
  authCardStyles,
  type AuthCardProps,
  type AuthCardUser,
} from './auth-card/index.js'
export {
  FileViewer,
  FileViewerService,
  FileViewerSkeleton,
  FileViewerTabs,
  type FileViewerDocument,
  type FileViewerMarkdownBlock,
} from './file-viewer/index.js'
export {
  InboxContentToolbar,
  InboxDetail,
  InboxLayout,
  InboxList,
  InboxListItem,
  InboxListToolbar,
  inboxStyles,
  type InboxContentToolbarProps,
  type InboxDetailProps,
  type InboxFilterMode,
  type InboxGroup,
  type InboxItem,
  type InboxLayoutProps,
  type InboxListItemProps,
  type InboxListProps,
  type InboxListToolbarProps,
  type InboxSortMode,
} from './inbox/index.js'
export {
  FileExplorerWidget,
  LogsWidget,
  WidgetContent,
  WidgetMenu,
  WidgetService,
  getWidgetService,
  setWidgetService,
  widgetStyles,
  type FileExplorerNode,
  type FileExplorerWidgetProps,
  type LogsWidgetProps,
  type WidgetContentProps,
  type WidgetMenuProps,
  type WidgetRegistration,
} from './widgets/index.js'
export {
  WORKSPACE_COLORS,
  WORKSPACE_ICONS,
  WorkspaceIcon,
  resolveWorkspaceColorHex,
  resolveWorkspaceIconId,
  type WorkspaceColorId,
  type WorkspaceIconId,
} from './workspace-settings/index.js'
export {
  ForgeIcon,
  parseRepoRemote,
  type GitForgeKind,
  type ParsedRepoRemote,
} from './repo-forge/index.js'
export {
  PeriodPicker,
  buildPeriodOptions,
  detectPeriodSelection,
  periodPickerStyles,
  type PeriodKind,
  type PeriodOption,
  type PeriodPickerProps,
  type PeriodSelection,
} from './period-picker/index.js'
export { PaneDrawer, paneDrawerStyles, type PaneDrawerProps } from './pane-drawer/index.js'
