import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  baseArtifactFrontmatterSchema,
  parseCommonArtifactHeader,
  parseSlugDateIso,
} from '../common.js'
import {
  cleanTemplateText,
  extractBodyMarkdownSection,
  parseLeadingFrontmatter,
} from '../markdown.js'
import { parseProgressLog } from './progress-log.js'

// Constants -------------------------------------------------------------------
const PHASE_HEADING_PATTERN = /^###\s+Phase\b/gim
const CHECKLIST_LINE_PATTERN = /^(\s*)-\s+\[([ xX])\]\s+(.+)$/

/** Zod schema validating leading YAML frontmatter for `PLAN.md` artifacts. */
export const planFrontmatterSchema = baseArtifactFrontmatterSchema.pick({
  title: true,
  status: true,
  branch: true,
  issue: true,
})

// Types -----------------------------------------------------------------------
/** Validated YAML frontmatter shape for `PLAN.md` artifacts. */
export type PlanFrontmatter = z.infer<typeof planFrontmatterSchema>

/** Raw contents of a Difflab `PLAN.md` artifact and optional sibling `logs.jsonl` / `logs.txt`. */
export type PlanArtifactInput = {
  slug?: string
  planMd: string
  logsJsonl?: string | null
  logsTxt?: string | null
  fallbackDateIso?: string
}

/** Structured fields extracted purely from a `PLAN.md` document and optional `logs.txt`. */
export type ParsedPlanArtifact = {
  title: string
  status: string | null
  branchName: string | null
  issueRef: string | null
  phasesTotal: number
  tasksTotal: number
  tasksCompleted: number
  validationTasksTotal: number
  validationTasksCompleted: number
  logTimestamps: string[]
  startedAt: string | null
  endedAt: string | null
  durationMs: number | null
}

// API -------------------------------------------------------------------------
/** Parse a `PLAN.md` document (and optional sibling `logs.txt`) into structured metadata and task counts. */
export function parsePlanArtifact(
  input: PlanArtifactInput,
  context?: ArtifactParseContext<typeof planFrontmatterSchema>,
): ParsedPlanArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.planMd, planFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    fallbackIssueFromBody: true,
    frontmatter: fm,
    alreadySplit: true,
  })

  const phasesSection = extractBodyMarkdownSection(body, 'Phases') ?? ''
  const phasesTotal = [...phasesSection.matchAll(PHASE_HEADING_PATTERN)].length
  const counts = countPhaseTasks(phasesSection)

  const progressLog = parseProgressLog(input.logsJsonl ?? input.logsTxt ?? '')
  const slugIso = input.slug ? parseSlugDateIso(input.slug) : null
  const startedAt = progressLog.startedAt ?? slugIso ?? input.fallbackDateIso ?? null
  const endedAt = progressLog.endedAt
  const durationMs = progressLog.durationMs

  return {
    title: header.title,
    status: header.status,
    branchName: header.branchName,
    issueRef: header.issueRef,
    phasesTotal,
    tasksTotal: counts.tasksTotal,
    tasksCompleted: counts.tasksCompleted,
    validationTasksTotal: counts.validationTasksTotal,
    validationTasksCompleted: counts.validationTasksCompleted,
    logTimestamps: progressLog.timestamps,
    startedAt,
    endedAt,
    durationMs,
  }
}

/**
 * First-class `PLAN.md` + `logs.txt` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data`, validated `frontmatter`, and plan progress helpers.
 */
export const PlanArtifact = defineArtifact({
  name: 'plan',
  frontmatterSchema: planFrontmatterSchema,
  getMarkdown: (input: PlanArtifactInput) => input.planMd,
  parse: parsePlanArtifact,
  methods: {
    /** Return true when the plan status is completed or all tracked tasks and validations are checked. */
    isComplete: (parsed: ParsedPlanArtifact): boolean => {
      if (parsed.status && /^(?:completed|done)$/i.test(parsed.status)) return true
      const total = parsed.tasksTotal + parsed.validationTasksTotal
      const completed = parsed.tasksCompleted + parsed.validationTasksCompleted
      return total > 0 && completed === total
    },
    /** Return the fraction of tracked tasks and validation checks completed (`0..1`), or `null` if none exist. */
    completionRatio: (parsed: ParsedPlanArtifact): number | null => {
      const total = parsed.tasksTotal + parsed.validationTasksTotal
      if (total === 0) return null
      return (parsed.tasksCompleted + parsed.validationTasksCompleted) / total
    },
    /** Return true when the plan links a tracked issue reference. */
    hasIssue: (parsed: ParsedPlanArtifact): boolean => parsed.issueRef !== null,
  },
})

// Helpers ---------------------------------------------------------------------
function countPhaseTasks(phasesSection: string): {
  tasksTotal: number
  tasksCompleted: number
  validationTasksTotal: number
  validationTasksCompleted: number
} {
  let tasksTotal = 0
  let tasksCompleted = 0
  let validationTasksTotal = 0
  let validationTasksCompleted = 0
  let inValidationBlock = false

  for (const rawLine of phasesSection.split(/\r?\n/)) {
    if (/^###\s+/.test(rawLine)) {
      inValidationBlock = false
      continue
    }
    const match = CHECKLIST_LINE_PATTERN.exec(rawLine)
    if (!match) continue
    const indent = (match[1] ?? '').length
    const checked = (match[2] ?? '').toLowerCase() === 'x'
    const label = (match[3] ?? '').trim()

    if (indent === 0 && /^Validation$/i.test(label)) {
      inValidationBlock = true
      continue
    }
    if (indent === 0) {
      inValidationBlock = false
      if (!cleanTemplateText(label)) continue
      tasksTotal += 1
      if (checked) tasksCompleted += 1
      continue
    }
    if (inValidationBlock) {
      if (!cleanTemplateText(label)) continue
      validationTasksTotal += 1
      if (checked) validationTasksCompleted += 1
    }
  }

  return { tasksTotal, tasksCompleted, validationTasksTotal, validationTasksCompleted }
}
