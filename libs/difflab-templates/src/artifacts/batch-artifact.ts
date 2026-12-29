import { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  baseArtifactFrontmatterSchema,
  extractIssueRef,
  parseCommonArtifactHeader,
  parseSlugDateIso,
} from '../common.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  createFrontmatterEnumSchema,
  extractBodyMarkdownSection,
  extractFirstUrl,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'
import { parseProgressLog } from './progress-log.js'

// Constants -------------------------------------------------------------------
const BATCH_MODES = ['plan', 'review', 'refactor', 'merge'] as const
const BATCH_ITEM_STATUSES = [
  'pending',
  'in_progress',
  'in_review',
  'completed',
  'blocked',
  'skipped',
] as const
const BATCH_HANDOFF_MODES = ['merged', 'pr-open', 'local-done'] as const

const WAVE_HEADING_PATTERN = /^###\s+Wave\s+(\d+)\b/i
const ITEM_LINE_PATTERN =
  /^-\s+\[([ xX])\]\s+`?([a-zA-Z0-9][a-zA-Z0-9._-]*)`?\s*(?:—|--|-|:)\s*(.+)$/
const ITEM_FIELD_PATTERN = /^\s+-\s+([A-Za-z][A-Za-z ]*):\s*(.+)$/

/** Zod schema for supported `difflab-batch` execution modes. */
export const batchModeSchema = z.enum(BATCH_MODES)

/** Zod schema for per-item lifecycle statuses inside `BATCH.md`. */
export const batchItemStatusSchema = z.enum(BATCH_ITEM_STATUSES)

/** Zod schema for wave dependency handoff gates inside `BATCH.md`. */
export const batchHandoffModeSchema = z.enum(BATCH_HANDOFF_MODES)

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

/** Lifecycle status of one work item inside a batch wave. */
export type BatchItemStatus = z.infer<typeof batchItemStatusSchema>

/** Dependency handoff condition required before downstream items start. */
export type BatchHandoffMode = z.infer<typeof batchHandoffModeSchema>

/** Validated YAML frontmatter shape for `BATCH.md` artifacts. */
export type BatchFrontmatter = z.infer<typeof batchFrontmatterSchema>

/** Raw contents of a Difflab `BATCH.md` artifact and optional sibling `logs.txt`. */
export type BatchArtifactInput = {
  slug?: string
  batchMd: string
  logsTxt?: string | null
  fallbackDateIso?: string
}

/** One parsed PR-sized work item inside a `BATCH.md` wave section. */
export type ParsedBatchItem = {
  id: string
  wave: number
  title: string
  checked: boolean
  status: BatchItemStatus
  handler: string
  dependsOn: string[]
  handoff: BatchHandoffMode
  branch: string | null
  issueRef: string | null
  prUrl: string | null
}

/** Structured fields and dependency graph analysis extracted purely from `BATCH.md`. */
export type ParsedBatchArtifact = {
  title: string
  mode: BatchMode | null
  rawStatus: string
  baseBranch: string | null
  branch: string | null
  artifactsDir: string | null
  trackerProject: string | null
  items: ParsedBatchItem[]
  itemsTotal: number
  itemsCompleted: number
  hasCycle: boolean
  cyclePath: string[]
  readyItemIds: string[]
  logTimestamps: string[]
  startedAt: string | null
  endedAt: string | null
  durationMs: number | null
}

// API -------------------------------------------------------------------------
/** Parse a `BATCH.md` artifact (and optional sibling `logs.txt`) into waves, items, and DAG readiness. */
export function parseBatchArtifact(
  input: BatchArtifactInput,
  context?: ArtifactParseContext<typeof batchFrontmatterSchema>,
): ParsedBatchArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.batchMd, batchFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    frontmatter: fm,
    alreadySplit: true,
  })

  const wavesSection = extractBodyMarkdownSection(body, 'Waves') ?? ''
  const items = parseWaveItems(wavesSection)
  const itemsCompleted = items.filter((item) => isItemDone(item)).length

  const dag = analyzeDependencyGraph(items)
  const progressLog = parseProgressLog(input.logsTxt ?? '')
  const slugIso = input.slug ? parseSlugDateIso(input.slug) : null

  return {
    title: header.title,
    mode: fm?.mode ?? null,
    rawStatus: header.status ?? 'draft',
    baseBranch: fm?.base_branch ?? null,
    branch: fm?.branch ?? null,
    artifactsDir: fm?.artifacts_dir ?? null,
    trackerProject: fm?.tracker_project ?? null,
    items,
    itemsTotal: items.length,
    itemsCompleted,
    hasCycle: dag.hasCycle,
    cyclePath: dag.cyclePath,
    readyItemIds: dag.readyItemIds,
    logTimestamps: progressLog.timestamps,
    startedAt: progressLog.startedAt ?? slugIso ?? input.fallbackDateIso ?? null,
    endedAt: progressLog.endedAt,
    durationMs: progressLog.durationMs,
  }
}

/**
 * First-class `BATCH.md` + `logs.txt` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data`, validated `frontmatter`, and DAG helpers.
 */
export const BatchArtifact = defineArtifact({
  name: 'batch',
  frontmatterSchema: batchFrontmatterSchema,
  getMarkdown: (input: BatchArtifactInput) => input.batchMd,
  parse: parseBatchArtifact,
  methods: {
    /** Return true when the batch status is completed or every tracked work item is complete. */
    isComplete: (parsed: ParsedBatchArtifact): boolean => {
      if (/^(?:completed|done)$/i.test(parsed.rawStatus)) return true
      return parsed.itemsTotal > 0 && parsed.itemsCompleted === parsed.itemsTotal
    },
    /** Return true when the work-item dependency graph contains a cycle. */
    hasCycle: (parsed: ParsedBatchArtifact): boolean => parsed.hasCycle,
    /** Return work items that are currently eligible to start. */
    readyItems: (parsed: ParsedBatchArtifact): ParsedBatchItem[] => {
      const readySet = new Set(parsed.readyItemIds)
      return parsed.items.filter((item) => readySet.has(item.id))
    },
    /** Return the fraction of completed batch items (`0..1`), or `null` when no items exist. */
    completionRatio: (parsed: ParsedBatchArtifact): number | null => {
      if (parsed.itemsTotal === 0) return null
      return parsed.itemsCompleted / parsed.itemsTotal
    },
    /** Return all direct and transitive downstream items depending on `itemId` in wave order. */
    downstreamItems: (parsed: ParsedBatchArtifact, itemId: string): ParsedBatchItem[] => {
      return collectDownstreamItems(parsed.items, itemId)
    },
  },
})

// Helpers ---------------------------------------------------------------------
type MutableBatchItem = {
  id: string
  wave: number
  title: string
  checked: boolean
  explicitStatus: BatchItemStatus | null
  handler: string
  dependsOn: string[]
  handoff: BatchHandoffMode
  branch: string | null
  issueRef: string | null
  prUrl: string | null
}

function parseWaveItems(wavesSection: string): ParsedBatchItem[] {
  const items: MutableBatchItem[] = []
  let currentWave: number | null = null
  let currentItem: MutableBatchItem | null = null

  for (const rawLine of wavesSection.split(/\r?\n/)) {
    const waveMatch = WAVE_HEADING_PATTERN.exec(rawLine)
    if (waveMatch?.[1]) {
      currentWave = Number(waveMatch[1])
      currentItem = null
      continue
    }

    const itemMatch = ITEM_LINE_PATTERN.exec(rawLine)
    if (itemMatch) {
      const rawId = cleanOptionalValue(stripTicks(itemMatch[2] ?? ''))
      const rawTitle = cleanTemplateText(itemMatch[3] ?? '')
      if (!rawId || !rawTitle) {
        currentItem = null
        continue
      }
      const checked = (itemMatch[1] ?? '').toLowerCase() === 'x'
      currentItem = {
        id: rawId,
        wave: currentWave ?? 1,
        title: rawTitle,
        checked,
        explicitStatus: null,
        handler: 'flow go autospec',
        dependsOn: [],
        handoff: 'pr-open',
        branch: null,
        issueRef: null,
        prUrl: null,
      }
      items.push(currentItem)
      continue
    }

    if (!currentItem) continue
    const fieldMatch = ITEM_FIELD_PATTERN.exec(rawLine)
    if (!fieldMatch?.[1] || !fieldMatch[2]) continue
    applyItemField(currentItem, fieldMatch[1].trim().toLowerCase(), fieldMatch[2].trim())
  }

  return items.map((item) => ({
    id: item.id,
    wave: item.wave,
    title: item.title,
    checked: item.checked,
    status: item.explicitStatus ?? (item.checked ? 'completed' : 'pending'),
    handler: item.handler,
    dependsOn: item.dependsOn,
    handoff: item.handoff,
    branch: item.branch,
    issueRef: item.issueRef,
    prUrl: item.prUrl,
  }))
}

function applyItemField(item: MutableBatchItem, key: string, rawValue: string): void {
  const value = stripTicks(rawValue)
  if (key === 'status') {
    const cleaned = cleanOptionalValue(value)?.toLowerCase()
    const parsed = batchItemStatusSchema.safeParse(cleaned)
    if (parsed.success) item.explicitStatus = parsed.data
    return
  }
  if (key === 'handler') {
    const cleaned = cleanOptionalValue(value)
    if (cleaned) item.handler = cleaned
    return
  }
  if (key === 'depends on' || key === 'depends') {
    item.dependsOn = parseDependencyList(value)
    return
  }
  if (key === 'handoff') {
    const cleaned = cleanOptionalValue(value)?.toLowerCase()
    const parsed = batchHandoffModeSchema.safeParse(cleaned)
    if (parsed.success) item.handoff = parsed.data
    return
  }
  if (key === 'branch') {
    item.branch = cleanOptionalValue(value)
    return
  }
  if (key === 'issue') {
    const cleaned = cleanOptionalValue(value)
    item.issueRef = cleaned ? (extractIssueRef(cleaned) ?? cleaned) : null
    return
  }
  if (key === 'pr') {
    const cleaned = cleanOptionalValue(value)
    item.prUrl = cleaned ? (extractFirstUrl(cleaned) ?? cleaned) : null
  }
}

function parseDependencyList(raw: string): string[] {
  const cleaned = cleanOptionalValue(raw)
  if (!cleaned) return []
  const deps: string[] = []
  for (const part of cleaned.split(/[,;]/)) {
    const token = cleanOptionalValue(stripTicks(part))
    if (token && !deps.includes(token)) {
      deps.push(token)
    }
  }
  return deps
}

function analyzeDependencyGraph(items: ParsedBatchItem[]): {
  hasCycle: boolean
  cyclePath: string[]
  readyItemIds: string[]
} {
  const byId = new Map<string, ParsedBatchItem>()
  for (const item of items) {
    byId.set(item.id, item)
  }

  const visitState = new Map<string, 'visiting' | 'visited'>()
  const stack: string[] = []
  const cyclicOrBlocked = new Set<string>()
  let cyclePath: string[] = []

  const visit = (id: string): boolean => {
    const state = visitState.get(id)
    if (state === 'visiting') {
      const startIndex = stack.indexOf(id)
      const loop = startIndex >= 0 ? [...stack.slice(startIndex), id] : [id]
      if (cyclePath.length === 0) cyclePath = loop
      for (const member of loop) cyclicOrBlocked.add(member)
      return true
    }
    if (state === 'visited') {
      return cyclicOrBlocked.has(id)
    }

    visitState.set(id, 'visiting')
    stack.push(id)

    const item = byId.get(id)
    let leadsToCycle = false
    if (item) {
      for (const depId of item.dependsOn) {
        if (!byId.has(depId)) continue
        if (visit(depId)) {
          leadsToCycle = true
        }
      }
    }

    stack.pop()
    visitState.set(id, 'visited')
    if (leadsToCycle) cyclicOrBlocked.add(id)
    return leadsToCycle
  }

  for (const item of items) {
    visit(item.id)
  }

  const readyItemIds: string[] = []
  for (const item of items) {
    if (item.checked || item.status !== 'pending') continue
    if (cyclicOrBlocked.has(item.id)) continue
    const allDepsMet = item.dependsOn.every((depId) => {
      const dep = byId.get(depId)
      if (!dep) return false
      return isDependencySatisfied(dep, item.handoff)
    })
    if (allDepsMet) {
      readyItemIds.push(item.id)
    }
  }

  return {
    hasCycle: cyclePath.length > 0,
    cyclePath,
    readyItemIds,
  }
}

function isDependencySatisfied(dep: ParsedBatchItem, requiredHandoff: BatchHandoffMode): boolean {
  if (isItemDone(dep)) return true
  if (requiredHandoff === 'pr-open') {
    return dep.status === 'in_review' || dep.prUrl !== null
  }
  return false
}

function isItemDone(item: ParsedBatchItem): boolean {
  return item.checked || item.status === 'completed' || item.status === 'skipped'
}

function collectDownstreamItems(items: ParsedBatchItem[], rootId: string): ParsedBatchItem[] {
  const childrenByParent = new Map<string, string[]>()
  const indexById = new Map<string, number>()
  const itemById = new Map<string, ParsedBatchItem>()

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!item) continue
    indexById.set(item.id, index)
    itemById.set(item.id, item)
    for (const depId of item.dependsOn) {
      const children = childrenByParent.get(depId)
      if (children) {
        children.push(item.id)
      } else {
        childrenByParent.set(depId, [item.id])
      }
    }
  }

  const visited = new Set<string>([rootId])
  const queue: string[] = [...(childrenByParent.get(rootId) ?? [])]
  const affected: ParsedBatchItem[] = []

  while (queue.length > 0) {
    const currentId = queue.shift()
    if (!currentId || visited.has(currentId)) continue
    visited.add(currentId)
    const item = itemById.get(currentId)
    if (item) {
      affected.push(item)
    }
    for (const nextId of childrenByParent.get(currentId) ?? []) {
      if (!visited.has(nextId)) {
        queue.push(nextId)
      }
    }
  }

  return affected.sort((a, b) => {
    if (a.wave !== b.wave) return a.wave - b.wave
    return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0)
  })
}

function stripTicks(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}
