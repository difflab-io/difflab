import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  baseArtifactFrontmatterSchema,
  importProvenanceFrontmatterSchema,
  parseCommonArtifactHeader,
} from '../common.js'
import {
  cleanTemplateText,
  extractBodyMarkdownSection,
  extractBulletItems,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'

// Constants -------------------------------------------------------------------
/** Zod schema validating leading YAML frontmatter for `imported-artifact.md` wrappers. */
export const importedArtifactFrontmatterSchema = baseArtifactFrontmatterSchema
  .pick({ title: true })
  .extend({
    ...importProvenanceFrontmatterSchema.shape,
    legacy_repo: frontmatterOptionalSchema,
    legacy_slug: frontmatterOptionalSchema,
    legacy_date: frontmatterOptionalSchema,
    imported_at: frontmatterOptionalSchema,
  })

// Types -----------------------------------------------------------------------
/** Validated YAML frontmatter shape for `imported-artifact.md` wrappers. */
export type ImportedArtifactFrontmatter = z.infer<typeof importedArtifactFrontmatterSchema>

/** Raw contents of a wrapped legacy artifact created from `imported-artifact.md`. */
export type ImportedArtifactInput = {
  slug?: string
  markdown: string
}

/** Structured provenance and content extracted purely from an `imported-artifact.md` document. */
export type ParsedImportedArtifact = {
  title: string
  imported: boolean
  importedFrom: string | null
  legacySource: string | null
  legacyRepo: string | null
  legacySlug: string | null
  legacyDate: string | null
  importedAt: string | null
  compatibilityNotes: string[]
  originalContent: string
}

// API -------------------------------------------------------------------------
/** Parse an `imported-artifact.md` document into structured frontmatter provenance and original content. */
export function parseImportedArtifact(
  input: ImportedArtifactInput,
  context?: ArtifactParseContext<typeof importedArtifactFrontmatterSchema>,
): ParsedImportedArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.markdown, importedArtifactFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    frontmatter: fm,
    alreadySplit: true,
  })

  const imported = fm?.imported === true
  const importedFrom = fm?.imported_from ?? null
  const legacySource = fm?.legacy_source ?? null
  const legacyRepo = fm?.legacy_repo ?? null
  const legacySlug = fm?.legacy_slug ?? null
  const legacyDate = fm?.legacy_date ?? null
  const importedAt = fm?.imported_at ?? null

  const compatSection = extractBodyMarkdownSection(body, 'Compatibility notes')
  const compatibilityNotes =
    fm && fm.compatibility_notes.length > 0
      ? fm.compatibility_notes
      : extractBulletItems(compatSection)

  const originalSection = extractBodyMarkdownSection(body, 'Original content')
  const originalContent = cleanTemplateText(originalSection) ?? ''

  return {
    title: header.title,
    imported,
    importedFrom,
    legacySource,
    legacyRepo,
    legacySlug,
    legacyDate,
    importedAt,
    compatibilityNotes,
    originalContent,
  }
}

/**
 * First-class `imported-artifact.md` contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data`, validated `frontmatter`, and provenance helpers.
 */
export const ImportedArtifact = defineArtifact({
  name: 'imported-artifact',
  frontmatterSchema: importedArtifactFrontmatterSchema,
  getMarkdown: (input: ImportedArtifactInput) => input.markdown,
  parse: parseImportedArtifact,
  methods: {
    /** Return true when one or more migration compatibility notes were recorded. */
    hasCompatibilityNotes: (parsed: ParsedImportedArtifact): boolean =>
      parsed.compatibilityNotes.length > 0,
    /** Return true when a read-only legacy source path is recorded in provenance frontmatter. */
    hasLegacySource: (parsed: ParsedImportedArtifact): boolean => parsed.legacySource !== null,
  },
})
