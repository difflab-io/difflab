import { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  baseArtifactFrontmatterSchema,
  parseCommonArtifactHeader,
  parseSlugDateIso,
} from '../common.js'
import {
  cleanTemplateText,
  createFrontmatterEnumSchema,
  extractBodyMarkdownSection,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'
import { parseProgressLog } from './progress-log.js'

// Constants -------------------------------------------------------------------
const BATCH_MODES = ['plan', 'review', 'refactor', 'merge'] as const
const WAVE_HEADING_PATTERN = /^###\s+Wave\b/gim
const CHECKLIST_LINE_PATTERN = /^-\s+\[([ xX])\]\s+(.+)$/

/** Zod schema for supported `difflab-batch` execution modes. */
export const batchModeSchema = z.enum(BATCH_MODES)

/** Zod schema validating leading YAML frontmatter for `BATCH.md` artifacts. */
export const batchFrontmatterSchema = baseArtifactFrontmatterSchema
  .pick({
    title: true,
    status: true,
    branch: true,
    issue: true,
  })
  .extend({
    mode: createFrontmatterEnumSchema(BATCH_MODES),
    base_branch: frontmatterOptionalSchema,
    artifacts_dir: frontmatterOptionalSchema,
    tracker_project: frontmatterOptionalSchema,
  })

// Types -----------------------------------------------------------------------
/** Supported `difflab-batch` execution mode. */
export type BatchMode = z.infer<typeof batchModeSchema>

/** Validated YAML frontmatter shape for `BATCH.md` artifacts. */
export type BatchFrontmatter = z.infer<typeof batchFrontmatterSchema>

/** Raw contents of a Difflab `BATCH.md` artifact and optional sibling `logs.jsonl` / `logs.txt`. */
export type BatchArtifactInput = {
  slug?: string
  batchMd: string
  logsJsonl?: string | null
  logsTxt?: string | null
  fallbackDateIso?: string
}

/** Structured frontmatter metadata and rollup counts extracted purely from `BATCH.md` and `logs.txt`. */
export type ParsedBatchArtifact = {
  title: string
  mode: BatchMode | null
  status: string | null
  baseBranch: string | null
  branchName: string | null
  issueRef: string | null
  artifactsDir: string | null
  trackerProject: string | null
  wavesTotal: number
  itemsTotal: number
  itemsCompleted: number
  logTimestamps: string[]
  startedAt: string | null
  endedAt: string | null
  durationMs: number | null
}

// API -------------------------------------------------------------------------
/** Parse a `BATCH.md` document (and optional sibling `logs.txt`) into structured metadata and rollup counts. */
export function parseBatchArtifact(
  input: BatchArtifactInput,
  context?: ArtifactParseContext<typeof batchFrontmatterSchema>,
): ParsedBatchArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.batchMd, batchFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    fallbackIssueFromBody: true,
    frontmatter: fm,
    alreadySplit: true,
  })

  const wavesSection = extractBodyMarkdownSection(body, 'Waves') ?? ''
  const wavesTotal = [...wavesSection.matchAll(WAVE_HEADING_PATTERN)].length
  const counts = countWaveItems(wavesSection)

  const progressLog = parseProgressLog(input.logsJsonl ?? input.logsTxt ?? '')
  const slugIso = input.slug ? parseSlugDateIso(input.slug) : null

  return {
    title: header.title,
    mode: fm?.mode ?? null,
    status: header.status,
    baseBranch: fm?.base_branch ?? null,
    branchName: header.branchName,
    issueRef: header.issueRef,
    artifactsDir: fm?.artifacts_dir ?? null,
    trackerProject: fm?.tracker_project ?? null,
    wavesTotal,
    itemsTotal: counts.itemsTotal,
    itemsCompleted: counts.itemsCompleted,
    logTimestamps: progressLog.timestamps,
    startedAt: progressLog.startedAt ?? slugIso ?? input.fallbackDateIso ?? null,
    endedAt: progressLog.endedAt,
    durationMs: progressLog.durationMs,
  }
}

/**
 * First-class `BATCH.md` + `logs.txt` artifact contract built with `defineArtifact`.
 * Mirrors `PlanArtifact` by extracting frontmatter metadata, tracker linkage, and wave/item rollup counts.
 */
export const BatchArtifact = defineArtifact({
  name: 'batch',
  frontmatterSchema: batchFrontmatterSchema,
  getMarkdown: (input: BatchArtifactInput) => input.batchMd,
  parse: parseBatchArtifact,
  methods: {
    /** Return true when the batch status is completed or all tracked items are checked. */
    isComplete: (parsed: ParsedBatchArtifact): boolean => {
      if (parsed.status && /^(?:completed|done)$/i.test(parsed.status)) return true
      return parsed.itemsTotal > 0 && parsed.itemsCompleted === parsed.itemsTotal
    },
    /** Return the fraction of completed batch items (`0..1`), or `null` when no items exist. */
    completionRatio: (parsed: ParsedBatchArtifact): number | null => {
      if (parsed.itemsTotal === 0) return null
      return parsed.itemsCompleted / parsed.itemsTotal
    },
    /** Return true when the batch links a tracked issue or tracker project. */
    hasIssue: (parsed: ParsedBatchArtifact): boolean =>
      parsed.issueRef !== null || parsed.trackerProject !== null,
  },
})

// Helpers ---------------------------------------------------------------------
function countWaveItems(wavesSection: string): {
  itemsTotal: number
  itemsCompleted: number
} {
  let itemsTotal = 0
  let itemsCompleted = 0

  for (const rawLine of wavesSection.split(/\r?\n/)) {
    const match = CHECKLIST_LINE_PATTERN.exec(rawLine)
    if (!match) continue
    const checked = (match[1] ?? '').toLowerCase() === 'x'
    const label = (match[2] ?? '').trim()
    if (!cleanTemplateText(label)) continue
    itemsTotal += 1
    if (checked) itemsCompleted += 1
  }

  return { itemsTotal, itemsCompleted }
}
