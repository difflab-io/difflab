// API -------------------------------------------------------------------------
export { default as FileExplorerWidget } from './FileExplorerWidget.svelte'
export { default as LogsWidget } from './LogsWidget.svelte'
export { default as WidgetContent } from './WidgetContent.svelte'
export { default as WidgetMenu } from './WidgetMenu.svelte'
export { widgetStyles } from './styles.js'
export { WidgetService, getWidgetService, setWidgetService } from './widget-service.svelte.js'
export type {
  FileExplorerNode,
  FileExplorerWidgetProps,
  LogWidgetEntry,
  LogWidgetFormat,
  LogWidgetLevel,
  LogsWidgetProps,
  WidgetContentProps,
  WidgetMenuProps,
  WidgetRegistration,
} from './types.js'
