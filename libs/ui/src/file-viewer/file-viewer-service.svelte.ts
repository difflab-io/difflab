// API -------------------------------------------------------------------------
/** Pure-read reactive state manager for open file tabs inside a file viewer. */
export class FileViewerService {
  private selectionKey = $state<string | null>(null)
  private tabs = $state<string[]>([])
  private active = $state<string | null>(null)

  /** Returns the open tabs for the active selection without mutating state during render. */
  getOpenTabs(key: string | null, primaryPath: string | null): readonly string[] {
    if (key === this.selectionKey && this.tabs.length > 0) return this.tabs
    return primaryPath ? [primaryPath] : []
  }

  /** Returns the active tab path for the active selection without mutating state during render. */
  getActiveTabPath(key: string | null, primaryPath: string | null): string | null {
    if (key === this.selectionKey && this.active !== null) return this.active
    return primaryPath
  }

  /** Opens and activates a file tab for the given selection. */
  openTab(key: string | null, primaryPath: string | null, relativePath: string): void {
    const current = [...this.getOpenTabs(key, primaryPath)]
    if (!current.includes(relativePath)) {
      current.push(relativePath)
    }
    this.selectionKey = key
    this.tabs = current
    this.active = relativePath
  }

  /** Activates an open file tab for the given selection. */
  activateTab(key: string | null, primaryPath: string | null, relativePath: string): void {
    this.selectionKey = key
    this.tabs = [...this.getOpenTabs(key, primaryPath)]
    this.active = relativePath
  }

  /** Closes a non-primary tab and falls back to the previous tab. */
  closeTab(key: string | null, primaryPath: string | null, relativePath: string): void {
    if (relativePath === primaryPath) return
    const nextTabs = this.getOpenTabs(key, primaryPath).filter((tab) => tab !== relativePath)
    const currentActive = this.getActiveTabPath(key, primaryPath)
    this.selectionKey = key
    this.tabs = nextTabs
    this.active =
      currentActive === relativePath
        ? (nextTabs[nextTabs.length - 1] ?? primaryPath)
        : currentActive
  }
}
