import { navigating } from '$app/state'
import { FileViewerService } from '@difflab/ui'
import type { UiArtifactFile, UiArtifactItem } from './types.js'
import { progressLogsViewModel, type ProgressLogsViewModel } from './view-models/index.js'

// Types -----------------------------------------------------------------------
/** Reactive route-data snapshot consumed by `ArtifactDetailPresenter`. */
export type ArtifactDetailSource = {
  readonly selected: UiArtifactItem | null
  readonly files: ReadonlyArray<UiArtifactFile> | Promise<ReadonlyArray<UiArtifactFile>>
}

/** Presentation view model passed to `PlanDetail` and `FlowDetail`. */
export type ArtifactDetailViewModel = {
  readonly selected: UiArtifactItem | null
  readonly isNavigating: boolean
  readonly isLoading: boolean
  readonly hasError: boolean
  readonly filePaths: ReadonlyArray<string>
  readonly openTabs: ReadonlyArray<string>
  readonly activeTabPath: string | null
  readonly primaryPath: string | null
  readonly activeFile: UiArtifactFile | null
  readonly revisionCount: number
  readonly logs: ProgressLogsViewModel
}

// API -------------------------------------------------------------------------
/** Feature-level presenter owning artifact file loading, tab state, and log view-model mapping. */
export class ArtifactDetailPresenter {
  private readonly primaryFilename: string
  private readonly getSource: () => ArtifactDetailSource
  private readonly viewer = new FileViewerService()
  private loadedFiles = $state<ReadonlyArray<UiArtifactFile> | null>(null)
  private failed = $state(false)
  private loadSeq = 0

  constructor(primaryFilename: string, getSource: () => ArtifactDetailSource) {
    this.primaryFilename = primaryFilename
    this.getSource = getSource
  }

  /** Synchronize eager or streamed route `files` inside the owning route's `$effect`. */
  sync(): () => void {
    const { files } = this.getSource()
    if (!isFilesPromise(files)) {
      this.loadSeq += 1
      this.loadedFiles = files
      this.failed = false
      return () => {}
    }

    const seq = ++this.loadSeq
    this.loadedFiles = null
    this.failed = false
    void files.then(
      (resolved) => {
        if (seq !== this.loadSeq) return
        this.loadedFiles = resolved
        this.failed = false
      },
      () => {
        if (seq !== this.loadSeq) return
        this.loadedFiles = null
        this.failed = true
      },
    )

    return () => {
      if (seq === this.loadSeq) {
        this.loadSeq += 1
      }
    }
  }

  /** Resolved presentation view model for `PlanDetail` and `FlowDetail`. */
  readonly detail: ArtifactDetailViewModel = $derived.by(() => {
    const source = this.getSource()
    const files = isFilesPromise(source.files) ? this.loadedFiles : source.files
    const isNavigating = Boolean(navigating.to)
    const isLoading = files === null && !this.failed
    const logFile = files ? findLogFile(files) : null
    const primaryFile = files ? findPrimaryFile(files, this.primaryFilename, logFile) : null
    const primaryPath = primaryFile?.relativePath ?? null
    const selectionKey = source.selected?.id ?? null
    const openTabs = this.viewer.getOpenTabs(selectionKey, primaryPath)
    const activeTabPath = this.viewer.getActiveTabPath(selectionKey, primaryPath)
    const activeFile = files?.find((file) => file.relativePath === activeTabPath) ?? primaryFile

    return {
      selected: source.selected,
      isNavigating,
      isLoading,
      hasError: this.failed,
      filePaths: files?.map((file) => file.relativePath) ?? [],
      openTabs,
      activeTabPath,
      primaryPath,
      activeFile,
      revisionCount:
        files?.filter((file) => file.relativePath.startsWith('revisions/')).length ?? 0,
      logs: progressLogsViewModel.from(logFile),
    }
  })

  /** Open or focus a supporting artifact file tab. */
  openTab(path: string): void {
    const { selected, primaryPath } = this.detail
    this.viewer.openTab(selected?.id ?? null, primaryPath, path)
  }

  /** Activate an open artifact file tab. */
  activateTab(path: string): void {
    const { selected, primaryPath } = this.detail
    this.viewer.activateTab(selected?.id ?? null, primaryPath, path)
  }

  /** Close an open artifact file tab. */
  closeTab(path: string): void {
    const { selected, primaryPath } = this.detail
    this.viewer.closeTab(selected?.id ?? null, primaryPath, path)
  }
}

// Helpers ---------------------------------------------------------------------
function isFilesPromise(
  value: ReadonlyArray<UiArtifactFile> | Promise<ReadonlyArray<UiArtifactFile>>,
): value is Promise<ReadonlyArray<UiArtifactFile>> {
  return typeof (value as Promise<ReadonlyArray<UiArtifactFile>>).then === 'function'
}

function isProgressLogPath(path: string): boolean {
  return /(^|\/)logs?\.jsonl?$/i.test(path) || /(^|\/)logs?\.txt$/i.test(path)
}

function findLogFile(list: ReadonlyArray<UiArtifactFile>): UiArtifactFile | null {
  return (
    list.find((file) => /(^|\/)logs\.jsonl$/i.test(file.relativePath)) ??
    list.find((file) => /(^|\/)log\.jsonl?$/i.test(file.relativePath)) ??
    list.find((file) => /(^|\/)logs\.txt$/i.test(file.relativePath)) ??
    list.find((file) => /(^|\/)log\.txt$/i.test(file.relativePath)) ??
    null
  )
}

function findPrimaryFile(
  list: ReadonlyArray<UiArtifactFile>,
  primaryFilename: string,
  logFile: UiArtifactFile | null,
): UiArtifactFile | null {
  return (
    list.find((file) => file.relativePath === primaryFilename) ??
    list.find(
      (file) =>
        !file.relativePath.startsWith('revisions/') &&
        file.relativePath !== logFile?.relativePath &&
        !isProgressLogPath(file.relativePath),
    ) ??
    list[0] ??
    null
  )
}
