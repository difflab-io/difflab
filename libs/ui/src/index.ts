// API -------------------------------------------------------------------------
export {
  AuthCard,
  authCardStyles,
  type AuthCardProps,
  type AuthCardUser,
} from './auth-card/index.js'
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
  WidgetContent,
  WidgetMenu,
  WidgetService,
  getWidgetService,
  setWidgetService,
  type WidgetContentProps,
  type WidgetMenuItem,
  type WidgetMenuProps,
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
