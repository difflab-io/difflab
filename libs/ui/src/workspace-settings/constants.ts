// Constants -------------------------------------------------------------------
/** Supported workspace icon identifiers matching LGTM project icons. */
export const WORKSPACE_ICONS = [
  { id: 'box', label: 'Box' },
  { id: 'package', label: 'Package' },
  { id: 'layers', label: 'Layers' },
  { id: 'code', label: 'Code' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'cpu', label: 'CPU' },
  { id: 'database', label: 'Database' },
  { id: 'globe', label: 'Globe' },
  { id: 'rocket', label: 'Rocket' },
  { id: 'server', label: 'Server' },
  { id: 'shield', label: 'Shield' },
  { id: 'sparkles', label: 'Sparkles' },
  { id: 'wrench', label: 'Wrench' },
  { id: 'zap', label: 'Zap' },
  { id: 'book', label: 'Book' },
  { id: 'compass', label: 'Compass' },
] as const

/** Supported workspace color swatches matching LGTM project colors. */
export const WORKSPACE_COLORS = [
  { value: 'default', label: 'Default', hex: null },
  { value: 'blue', label: 'Blue', hex: '#3b82f6' },
  { value: 'violet', label: 'Violet', hex: '#8b5cf6' },
  { value: 'emerald', label: 'Emerald', hex: '#10b981' },
  { value: 'amber', label: 'Amber', hex: '#f59e0b' },
  { value: 'rose', label: 'Rose', hex: '#f43f5e' },
  { value: 'cyan', label: 'Cyan', hex: '#06b6d4' },
  { value: 'orange', label: 'Orange', hex: '#f97316' },
  { value: 'pink', label: 'Pink', hex: '#ec4899' },
] as const

// Types -----------------------------------------------------------------------
/** Canonical workspace icon identifier. */
export type WorkspaceIconId = (typeof WORKSPACE_ICONS)[number]['id']

/** Canonical workspace color identifier. */
export type WorkspaceColorId = (typeof WORKSPACE_COLORS)[number]['value']

// API -------------------------------------------------------------------------
/** Resolve a stored workspace icon string to a known icon id (`box` by default). */
export function resolveWorkspaceIconId(iconId?: string | null): WorkspaceIconId {
  const match = WORKSPACE_ICONS.find((entry) => entry.id === iconId)
  return match ? match.id : 'box'
}

/** Resolve a stored workspace color string to its swatch hex (`null` for default). */
export function resolveWorkspaceColorHex(colorId?: string | null): string | null {
  const match = WORKSPACE_COLORS.find((entry) => entry.value === colorId)
  return match ? match.hex : null
}
