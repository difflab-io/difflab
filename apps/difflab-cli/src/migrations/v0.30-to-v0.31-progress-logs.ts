import { readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { convertProgressLogToJsonl, parseProgressLog } from 'difflab-templates'
import { lstatOrNull, readdirOrEmpty } from 'utils/fsx'
import { PROGRESS_LOG_FILENAME } from '../logs/store.js'
import { defineStoreMigration } from './define.js'

// Constants -------------------------------------------------------------------
const ARTIFACT_KIND_DIRS = [
  'flows',
  'plans',
  'reviews',
  'batches',
  'explore',
  'blames',
  'rootcauses',
] as const

// Types -----------------------------------------------------------------------
/** Summary of an opt-in legacy `logs.txt` -> `logs.jsonl` migration pass. */
export type ProgressLogMigrationSummary = {
  readonly eligible: string[]
  readonly converted: string[]
  readonly alreadyMigrated: string[]
  readonly removedLegacy: string[]
  readonly convertedEntries: number
  readonly fallbackLines: number
}

// API -------------------------------------------------------------------------
/** Opt-in v0.30 -> v0.31 migration converting legacy `logs.txt` files to sibling UTC `logs.jsonl`. */
export const progressLogsMigrationV030ToV031 = defineStoreMigration({
  id: 'logs',
  fromVersion: '0.30',
  toVersion: '0.31',
  description: 'Convert legacy plain-text logs.txt files to sibling UTC logs.jsonl files',
  optIn: true,
  async check(ctx) {
    const summary = await migrateLegacyProgressLogs({
      workspacesDir: ctx.config.paths.workspaces,
      legacyProjectsDir: ctx.config.paths.legacyProjects,
      check: true,
    })
    return {
      pending: summary.eligible.map(
        (legacyPath) => `${legacyPath} -> ${join(dirname(legacyPath), PROGRESS_LOG_FILENAME)}`,
      ),
      headerMessage: `Pending legacy progress log conversions (${summary.eligible.length} eligible, ${summary.alreadyMigrated.length} already have ${PROGRESS_LOG_FILENAME}):`,
      emptyMessage: `No legacy logs.txt files need conversion (${summary.alreadyMigrated.length} already have ${PROGRESS_LOG_FILENAME}).`,
    }
  },
  async apply(ctx) {
    const summary = await migrateLegacyProgressLogs({
      workspacesDir: ctx.config.paths.workspaces,
      legacyProjectsDir: ctx.config.paths.legacyProjects,
      removeLegacy: ctx.removeLegacy,
    })
    if (summary.converted.length === 0) {
      return {
        appliedCount: 0,
        messages: [],
        emptyMessage: `No legacy logs.txt files converted (${summary.alreadyMigrated.length} already have ${PROGRESS_LOG_FILENAME}).`,
      }
    }
    const messages = summary.converted.map(
      (jsonlPath) => `Converted ${join(dirname(jsonlPath), 'logs.txt')} -> ${jsonlPath}`,
    )
    const removedSuffix =
      summary.removedLegacy.length > 0
        ? `, ${summary.removedLegacy.length} legacy logs.txt removed`
        : ' (legacy logs.txt preserved)'
    messages.push(
      `Progress log migration complete: ${summary.converted.length} converted (${summary.convertedEntries} parsed entries, ${summary.fallbackLines} preserved legacy lines), ${summary.alreadyMigrated.length} already migrated${removedSuffix}.`,
    )
    return {
      appliedCount: summary.converted.length,
      messages,
      emptyMessage: `No legacy logs.txt files converted (${summary.alreadyMigrated.length} already have ${PROGRESS_LOG_FILENAME}).`,
    }
  },
})

/** Inspect or convert legacy `logs.txt` artifact progress logs into sibling UTC `logs.jsonl` files. */
export async function migrateLegacyProgressLogs(options: {
  workspacesDir: string
  legacyProjectsDir?: string
  check?: boolean
  removeLegacy?: boolean
}): Promise<ProgressLogMigrationSummary> {
  const roots = await resolveLogScanRoots(options.workspacesDir, options.legacyProjectsDir)
  const eligible: string[] = []
  const converted: string[] = []
  const alreadyMigrated: string[] = []
  const removedLegacy: string[] = []
  let convertedEntries = 0
  let fallbackLines = 0

  for (const root of roots) {
    const legacyFiles = await findLegacyProgressLogs(root)
    for (const legacyPath of legacyFiles) {
      const jsonlPath = join(dirname(legacyPath), PROGRESS_LOG_FILENAME)
      if (await lstatOrNull(jsonlPath)) {
        alreadyMigrated.push(legacyPath)
        continue
      }
      eligible.push(legacyPath)
      if (options.check) continue

      const legacyStat = await stat(legacyPath)
      const raw = await readFile(legacyPath, 'utf8')
      const result = convertProgressLogToJsonl(raw, {
        fallbackTimestampIso: legacyStat.mtime.toISOString(),
      })

      await writeFile(jsonlPath, result.jsonl, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      await utimes(jsonlPath, legacyStat.atime, legacyStat.mtime)

      converted.push(jsonlPath)
      convertedEntries += result.convertedEntries
      fallbackLines += result.fallbackLines

      if (options.removeLegacy) {
        const verified = parseProgressLog(await readFile(jsonlPath, 'utf8'))
        if (verified.skippedLines === 0) {
          await rm(legacyPath)
          removedLegacy.push(legacyPath)
        }
      }
    }
  }

  return {
    eligible,
    converted,
    alreadyMigrated,
    removedLegacy,
    convertedEntries,
    fallbackLines,
  }
}

// Helpers ---------------------------------------------------------------------
async function resolveLogScanRoots(
  workspacesDir: string,
  legacyProjectsDir?: string,
): Promise<string[]> {
  const roots: string[] = []
  const wsStat = await lstatOrNull(workspacesDir)
  if (wsStat?.isDirectory() && !wsStat.isSymbolicLink()) {
    roots.push(workspacesDir)
  }
  if (legacyProjectsDir) {
    const legacyStat = await lstatOrNull(legacyProjectsDir)
    if (legacyStat?.isDirectory() && !legacyStat.isSymbolicLink()) {
      roots.push(legacyProjectsDir)
    }
  }
  return roots
}

async function findLegacyProgressLogs(rootDir: string): Promise<string[]> {
  const found: string[] = []
  for (const workspaceKey of (await readdirOrEmpty(rootDir)).sort()) {
    const wsDir = join(rootDir, workspaceKey)
    const wsStat = await lstatOrNull(wsDir)
    if (!wsStat?.isDirectory() || wsStat.isSymbolicLink()) continue

    for (const repoSlug of (await readdirOrEmpty(wsDir)).sort()) {
      const repoDir = join(wsDir, repoSlug)
      const repoStat = await lstatOrNull(repoDir)
      if (!repoStat?.isDirectory() || repoStat.isSymbolicLink()) continue

      for (const kindDirName of ARTIFACT_KIND_DIRS) {
        const kindDir = join(repoDir, kindDirName)
        const kindStat = await lstatOrNull(kindDir)
        if (!kindStat?.isDirectory() || kindStat.isSymbolicLink()) continue

        for (const slug of (await readdirOrEmpty(kindDir)).sort()) {
          const slugDir = join(kindDir, slug)
          const slugStat = await lstatOrNull(slugDir)
          if (!slugStat?.isDirectory() || slugStat.isSymbolicLink()) continue

          const logsTxtPath = join(slugDir, 'logs.txt')
          const logsStat = await lstatOrNull(logsTxtPath)
          if (logsStat?.isFile() && !logsStat.isSymbolicLink()) {
            found.push(logsTxtPath)
          }
        }
      }
    }
  }
  return found
}
