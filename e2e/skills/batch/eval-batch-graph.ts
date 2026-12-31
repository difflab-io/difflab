import {
  BatchArtifact,
  extractIssueRef,
  type BatchMode,
  type ParsedBatchArtifact,
} from 'difflab-templates'

// Constants -------------------------------------------------------------------
const WAVE_HEADING_PATTERN = /^###\s+Wave\s+(\d+)\b/i
const ITEM_LINE_PATTERN =
  /^-\s+\[([ xX])\]\s+`?([a-zA-Z0-9][a-zA-Z0-9._-]*)`?\s*(?:—|--|-|:)\s*(.+)$/
const ITEM_FIELD_PATTERN = /^\s+-\s+([A-Za-z][A-Za-z ]*):\s*(.+)$/
const VALID_STATUSES = new Set([
  'pending',
  'in_progress',
  'in_review',
  'completed',
  'blocked',
  'skipped',
])
const VALID_HANDOFFS = new Set(['merged', 'pr-open', 'local-done'])

// Types -----------------------------------------------------------------------
/** Eval-only parsed wave item used by Promptfoo batch skill assertions. */
export type EvalBatchItem = {
  id: string
  wave: number
  title: string
  checked: boolean
  status: 'pending' | 'in_progress' | 'in_review' | 'completed' | 'blocked' | 'skipped'
  handler: string
  dependsOn: string[]
  handoff: 'merged' | 'pr-open' | 'local-done'
  branch: string | null
  issueRef: string | null
  prUrl: string | null
}

/** Eval-only batch summary combining `BatchArtifact` frontmatter with Promptfoo wave/DAG assertions. */
export type EvalParsedBatch = ParsedBatchArtifact & {
  rawStatus: string
  mode: BatchMode | null
  items: EvalBatchItem[]
  hasCycle: boolean
  cyclePath: string[]
  readyItemIds: string[]
}

// API -------------------------------------------------------------------------
/** Parse `BATCH.md` via `BatchArtifact` and attach eval-only wave/DAG assertions for Promptfoo. */
export function parseBatchForEval(input: {
  slug: string
  batchMd: string
  logsTxt?: string | null
}): EvalParsedBatch {
  const base = BatchArtifact.parse(input).data
  const wavesSection = extractSection(input.batchMd, 'Waves')
  const items = parseWaveItems(wavesSection)
  const itemsCompleted = items.filter((item) => isItemDone(item)).length
  const dag = analyzeDag(items)

  return {
    ...base,
    rawStatus: base.status ?? 'draft',
    items,
    itemsTotal: items.length,
    itemsCompleted,
    hasCycle: dag.hasCycle,
    cyclePath: dag.cyclePath,
    readyItemIds: dag.readyItemIds,
  }
}

// Helpers ---------------------------------------------------------------------
function extractSection(markdown: string, heading: string): string {
  const lines = markdown.split(/\r?\n/)
  const startRe = new RegExp(`^##\\s+${heading}\\s*$`, 'i')
  let collecting = false
  const out: string[] = []
  for (const line of lines) {
    if (startRe.test(line)) {
      collecting = true
      continue
    }
    if (collecting && /^##\s+/.test(line)) break
    if (collecting) out.push(line)
  }
  return out.join('\n')
}

function parseWaveItems(wavesSection: string): EvalBatchItem[] {
  const items: Array<
    Omit<EvalBatchItem, 'status'> & { explicitStatus: EvalBatchItem['status'] | null }
  > = []
  let currentWave: number | null = null
  let currentItem: (typeof items)[number] | null = null

  for (const rawLine of wavesSection.split(/\r?\n/)) {
    const waveMatch = WAVE_HEADING_PATTERN.exec(rawLine)
    if (waveMatch?.[1]) {
      currentWave = Number(waveMatch[1])
      currentItem = null
      continue
    }

    const itemMatch = ITEM_LINE_PATTERN.exec(rawLine)
    if (itemMatch) {
      const id = cleanValue(stripTicks(itemMatch[2] ?? ''))
      const title = cleanValue(itemMatch[3] ?? '')
      if (!id || !title) {
        currentItem = null
        continue
      }
      currentItem = {
        id,
        wave: currentWave ?? 1,
        title,
        checked: (itemMatch[1] ?? '').toLowerCase() === 'x',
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
    const key = fieldMatch[1].trim().toLowerCase()
    const val = stripTicks(fieldMatch[2].trim())
    if (key === 'status') {
      const lowered = cleanValue(val)?.toLowerCase()
      if (lowered && VALID_STATUSES.has(lowered)) {
        currentItem.explicitStatus = lowered as EvalBatchItem['status']
      }
    } else if (key === 'handler') {
      const cleaned = cleanValue(val)
      if (cleaned) currentItem.handler = cleaned
    } else if (key === 'depends on' || key === 'depends') {
      const cleaned = cleanValue(val)
      currentItem.dependsOn = cleaned
        ? cleaned
            .split(/[,;]/)
            .map((part) => cleanValue(stripTicks(part)))
            .filter((part): part is string => part !== null)
        : []
    } else if (key === 'handoff') {
      const lowered = cleanValue(val)?.toLowerCase()
      if (lowered && VALID_HANDOFFS.has(lowered)) {
        currentItem.handoff = lowered as EvalBatchItem['handoff']
      }
    } else if (key === 'branch') {
      currentItem.branch = cleanValue(val)
    } else if (key === 'issue') {
      const cleaned = cleanValue(val)
      currentItem.issueRef = cleaned ? (extractIssueRef(cleaned) ?? cleaned) : null
    } else if (key === 'pr') {
      const cleaned = cleanValue(val)
      const urlMatch = cleaned ? /https?:\/\/[^\s)>]+/.exec(cleaned) : null
      currentItem.prUrl = urlMatch?.[0] ?? cleaned
    }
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

function analyzeDag(items: EvalBatchItem[]): {
  hasCycle: boolean
  cyclePath: string[]
  readyItemIds: string[]
} {
  const byId = new Map(items.map((item) => [item.id, item]))
  const state = new Map<string, 'visiting' | 'visited'>()
  const stack: string[] = []
  const cyclic = new Set<string>()
  let cyclePath: string[] = []

  const visit = (id: string): boolean => {
    const current = state.get(id)
    if (current === 'visiting') {
      const start = stack.indexOf(id)
      const loop = start >= 0 ? [...stack.slice(start), id] : [id]
      if (cyclePath.length === 0) cyclePath = loop
      for (const member of loop) cyclic.add(member)
      return true
    }
    if (current === 'visited') return cyclic.has(id)
    state.set(id, 'visiting')
    stack.push(id)
    let leadsToCycle = false
    for (const depId of byId.get(id)?.dependsOn ?? []) {
      if (byId.has(depId) && visit(depId)) leadsToCycle = true
    }
    stack.pop()
    state.set(id, 'visited')
    if (leadsToCycle) cyclic.add(id)
    return leadsToCycle
  }

  for (const item of items) visit(item.id)

  const readyItemIds: string[] = []
  for (const item of items) {
    if (item.checked || item.status !== 'pending' || cyclic.has(item.id)) continue
    const ready = item.dependsOn.every((depId) => {
      const dep = byId.get(depId)
      if (!dep) return false
      if (isItemDone(dep)) return true
      return item.handoff === 'pr-open' && (dep.status === 'in_review' || dep.prUrl !== null)
    })
    if (ready) readyItemIds.push(item.id)
  }

  return { hasCycle: cyclePath.length > 0, cyclePath, readyItemIds }
}

function isItemDone(item: EvalBatchItem): boolean {
  return item.checked || item.status === 'completed' || item.status === 'skipped'
}

function stripTicks(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function cleanValue(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /^(?:none|n\/a|-|—)$/i.test(trimmed)) return null
  if (/^\{\{[^}]+\}\}$/.test(trimmed) || /^\[[^\]()]+\]$/.test(trimmed)) return null
  return trimmed
}
