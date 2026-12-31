import type { LogWidgetEntry, LogWidgetFormat } from '@difflab/ui'
import { parseDisplayLogContent } from 'utils/logs'
import { defineViewModel } from 'utils/view-model'
import type { UiArtifactFile } from '../types.js'

// Types -----------------------------------------------------------------------
/** Presentation view model passed directly into `@difflab/ui` `LogsWidget`. */
export type ProgressLogsViewModel = {
  readonly entries: ReadonlyArray<LogWidgetEntry>
  readonly format: LogWidgetFormat
  readonly sourcePath: string | null
}

// API -------------------------------------------------------------------------
/** Pure view-model projection from a raw progress log artifact file to `LogsWidget` props. */
export const progressLogsViewModel = defineViewModel<UiArtifactFile | null, ProgressLogsViewModel>({
  from(logFile) {
    if (!logFile) {
      return {
        entries: [],
        format: 'empty',
        sourcePath: null,
      }
    }
    const parsed = parseDisplayLogContent(logFile.rawText)
    return {
      entries: parsed.entries,
      format: parsed.format,
      sourcePath: logFile.relativePath,
    }
  },
})
