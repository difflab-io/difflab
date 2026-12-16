import { defineArtifact } from './artifact.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  extractBulletItems,
  extractMarkdownSection,
  parseArtifactMarkdownMeta,
  splitLeadingFrontmatter,
} from './markdown.js'

// Types -----------------------------------------------------------------------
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
export function parseImportedArtifact(input: ImportedArtifactInput): ParsedImportedArtifact {
  const { frontmatter, body } = splitLeadingFrontmatter(input.markdown)
  const meta = parseArtifactMarkdownMeta(body, input.slug ?? '')
  const title = cleanTemplateText(meta.title) ?? input.slug ?? ''

  const imported = frontmatter.imported?.toLowerCase() === 'true'
  const importedFrom = cleanOptionalValue(frontmatter.imported_from)
  const legacySource = cleanOptionalValue(frontmatter.legacy_source)
  const legacyRepo = cleanOptionalValue(frontmatter.legacy_repo)
  const legacySlug = cleanOptionalValue(frontmatter.legacy_slug)
  const legacyDate = cleanOptionalValue(frontmatter.legacy_date)
  const importedAt = cleanOptionalValue(frontmatter.imported_at)

  const compatSection = extractMarkdownSection(body, 'Compatibility notes')
  const compatibilityNotes = extractBulletItems(compatSection)

  const originalSection = extractMarkdownSection(body, 'Original content')
  const originalContent = cleanTemplateText(originalSection) ?? ''

  return {
    title,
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
 * Parses once into a queryable document exposing `data` plus provenance helpers.
 */
export const ImportedArtifact = defineArtifact({
  name: 'imported-artifact',
  parse: parseImportedArtifact,
  methods: {
    /** Return true when one or more migration compatibility notes were recorded. */
    hasCompatibilityNotes: (parsed: ParsedImportedArtifact): boolean =>
      parsed.compatibilityNotes.length > 0,
    /** Return true when a read-only legacy source path is recorded in provenance frontmatter. */
    hasLegacySource: (parsed: ParsedImportedArtifact): boolean => parsed.legacySource !== null,
  },
})
