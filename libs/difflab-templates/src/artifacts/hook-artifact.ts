import { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  createFrontmatterEnumSchema,
  extractBodyMarkdownSection,
  extractBodyMetadataField,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'

// Constants -------------------------------------------------------------------
const HOOK_CATEGORIES = ['preference', 'event'] as const
const EVENT_HOOK_NAMES = new Set(['on-merge', 'on-batch-complete'])
const PREFERENCE_HOOK_NAMES = new Set([
  'on-batch-create',
  'on-batch-go',
  'on-batch-sync',
  'on-request-worktree',
  'on-release-worktree',
  'on-remote-delegation',
])

const LEGACY_HOOK_HEADING_PATTERN = /^#\s+Hook:\s*(.+)$/m
const STANDARD_HEADING_PATTERN = /^#\s+(.+)$/m
const ACTION_BULLET_PATTERN = /^-\s+([A-Za-z]+):\s*(.+)$/

/** Zod schema for hook categories (`preference` or `event`). */
export const hookCategorySchema = z.enum(HOOK_CATEGORIES)

/** Zod schema validating leading YAML frontmatter for canonical `HOOK.md` artifacts. */
export const hookFrontmatterSchema = z.object({
  name: frontmatterOptionalSchema,
  category: createFrontmatterEnumSchema(HOOK_CATEGORIES),
  handler: frontmatterOptionalSchema,
})

// Types -----------------------------------------------------------------------
/** Supported Difflab hook category (`preference` prompts/blocks when missing; `event` is optional no-op). */
export type HookCategory = z.infer<typeof hookCategorySchema>

/** Detected Markdown schema format for a parsed `HOOK.md` file. */
export type HookDocumentFormat = 'canonical' | 'legacy'

/** Validated YAML frontmatter shape for canonical `HOOK.md` artifacts. */
export type HookFrontmatter = z.infer<typeof hookFrontmatterSchema>

/** Raw contents of a Difflab `HOOK.md` definition file. */
export type HookArtifactInput = {
  slug?: string
  hookMd: string
}

/** Structured fields extracted purely from a canonical or legacy `HOOK.md` definition. */
export type ParsedHookArtifact = {
  name: string | null
  category: HookCategory | null
  handler: string | null
  requires: string[]
  receives: string[]
  returns: string[]
  trigger: string | null
  instructions: string | null
  format: HookDocumentFormat
}

// API -------------------------------------------------------------------------
/** Parse a canonical or legacy `HOOK.md` definition into normalized hook metadata. */
export function parseHookArtifact(
  input: HookArtifactInput,
  context?: ArtifactParseContext<typeof hookFrontmatterSchema>,
): ParsedHookArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.hookMd, hookFrontmatterSchema)
  const { body } = split

  const legacyHeading = LEGACY_HOOK_HEADING_PATTERN.exec(body)
  const standardHeading = STANDARD_HEADING_PATTERN.exec(body)
  const headingName = cleanOptionalValue(legacyHeading?.[1] ?? standardHeading?.[1])
  const name = fm?.name ?? headingName ?? cleanOptionalValue(input.slug)

  const actionSection = extractBodyMarkdownSection(body, 'Action')
  const actionFields = parseActionBullets(actionSection)

  const legacyMux = cleanOptionalValue(stripTicks(extractBodyMetadataField(body, 'Mux') ?? ''))
  const legacyAgent = cleanOptionalValue(stripTicks(extractBodyMetadataField(body, 'Agent') ?? ''))
  const legacyHandler =
    legacyMux && legacyAgent ? `${legacyMux}+${legacyAgent}` : (legacyMux ?? legacyAgent)

  const handler = fm?.handler ?? actionFields.handler ?? legacyHandler
  const category = fm?.category ?? inferHookCategory(name)
  const trigger = cleanTemplateText(extractBodyMarkdownSection(body, 'Trigger'))
  const instructions = cleanTemplateText(extractBodyMarkdownSection(body, 'Instructions'))
  const format: HookDocumentFormat = split.hasFrontmatter && !legacyHeading ? 'canonical' : 'legacy'

  return {
    name,
    category,
    handler,
    requires: actionFields.requires,
    receives: actionFields.receives,
    returns: actionFields.returns,
    trigger,
    instructions,
    format,
  }
}

/**
 * First-class `HOOK.md` artifact contract built with `defineArtifact`.
 * Supports both canonical YAML frontmatter definitions and legacy `difflab setup` hook files.
 */
export const HookArtifact = defineArtifact({
  name: 'hook',
  frontmatterSchema: hookFrontmatterSchema,
  getMarkdown: (input: HookArtifactInput) => input.hookMd,
  parse: parseHookArtifact,
  methods: {
    /** Return true when the hook uses canonical YAML frontmatter format. */
    isCanonical: (parsed: ParsedHookArtifact): boolean => parsed.format === 'canonical',
    /** Return true when the hook is a preference hook requiring registration before use. */
    isPreference: (parsed: ParsedHookArtifact): boolean => parsed.category === 'preference',
  },
})

// Helpers ---------------------------------------------------------------------
function parseActionBullets(section: string | null): {
  handler: string | null
  requires: string[]
  receives: string[]
  returns: string[]
} {
  let handler: string | null = null
  let requires: string[] = []
  let receives: string[] = []
  let returns: string[] = []

  if (!section) {
    return { handler, requires, receives, returns }
  }

  for (const line of section.split(/\r?\n/)) {
    const match = ACTION_BULLET_PATTERN.exec(line.trim())
    if (!match?.[1] || !match[2]) continue
    const key = match[1].trim().toLowerCase()
    const rawValue = stripTicks(match[2].trim())
    if (key === 'handler') {
      handler = cleanOptionalValue(rawValue)
    } else if (key === 'requires') {
      requires = splitListField(rawValue)
    } else if (key === 'receives') {
      receives = splitListField(rawValue)
    } else if (key === 'returns') {
      returns = splitListField(rawValue)
    }
  }

  return { handler, requires, receives, returns }
}

function splitListField(raw: string): string[] {
  const cleaned = cleanOptionalValue(raw)
  if (!cleaned) return []
  return cleaned
    .split(',')
    .map((part) => cleanOptionalValue(stripTicks(part)))
    .filter((part): part is string => part !== null)
}

function inferHookCategory(name: string | null): HookCategory | null {
  if (!name) return null
  const lowered = name.toLowerCase()
  if (PREFERENCE_HOOK_NAMES.has(lowered)) return 'preference'
  if (EVENT_HOOK_NAMES.has(lowered)) return 'event'
  return null
}

function stripTicks(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}
