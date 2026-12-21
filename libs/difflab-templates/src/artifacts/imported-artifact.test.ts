import { describe, expect, it } from 'bun:test'
import {
  ImportedArtifact,
  PlanArtifact,
  parseArtifactMarkdownMeta,
  splitLeadingFrontmatter,
} from '../index.js'

// Tests -----------------------------------------------------------------------
describe('ImportedArtifact', () => {
  describe('given a legacy artifact wrapped with frontmatter provenance', () => {
    const markdown = [
      '---',
      'imported: true',
      'imported_from: codevoyant',
      "legacy_source: '~/.codevoyant/plans/260401-sync.md'",
      'legacy_repo: difflab',
      'legacy_slug: 260401-sync',
      '---',
      '',
      '# Legacy Sync Plan',
      '',
      '## Compatibility notes',
      '',
      '- Missing original logs.txt timestamps',
      '',
      '## Original content',
      '',
      'Original verbatim body text.',
    ].join('\n')

    it('when parsed, then provenance, compatibility notes, and original content are extracted', () => {
      // Act
      const doc = ImportedArtifact.parse({ markdown })

      // Assert
      expect(doc.data.title).toBe('Legacy Sync Plan')
      expect(doc.data.imported).toBe(true)
      expect(doc.data.importedFrom).toBe('codevoyant')
      expect(doc.data.compatibilityNotes).toEqual(['Missing original logs.txt timestamps'])
      expect(doc.data.originalContent).toBe('Original verbatim body text.')
      expect(doc.hasCompatibilityNotes()).toBe(true)
      expect(doc.hasLegacySource()).toBe(true)
    })
  })
})

describe('parseArtifactMarkdownMeta', () => {
  describe('given Markdown with leading YAML frontmatter', () => {
    it('when status is declared in YAML frontmatter, then frontmatter takes precedence over body text', () => {
      // Arrange
      const content = [
        '---',
        'status: completed',
        '---',
        '',
        '# Plan',
        '',
        '- **Status:** draft',
      ].join('\n')

      // Act / Assert
      expect(parseArtifactMarkdownMeta(content, 'fallback')).toEqual({
        title: 'Plan',
        status: 'completed',
      })
    })

    it('when frontmatter omits status, then legacy body Status is used as fallback', () => {
      // Arrange
      const content = [
        '---',
        'imported: true',
        '---',
        '',
        '# Plan',
        '',
        '- **Status:** completed',
      ].join('\n')

      // Act / Assert
      expect(parseArtifactMarkdownMeta(content, 'fallback')).toEqual({
        title: 'Plan',
        status: 'completed',
      })
    })
  })

  describe('given malformed YAML frontmatter with legacy body metadata', () => {
    it('when split and parsed, then malformed YAML degrades gracefully to body fallback without throwing', () => {
      // Arrange
      const content = [
        '---',
        'status: [unclosed',
        '---',
        '',
        '# Recovered Plan',
        '',
        '- **Status:** in progress',
        '- **Branch:** feature/recover',
      ].join('\n')

      // Act
      const split = splitLeadingFrontmatter(content)
      const meta = parseArtifactMarkdownMeta(content, 'fallback')
      const plan = PlanArtifact.parse({ slug: '261219-recover', planMd: content })

      // Assert
      expect(split.hasFrontmatter).toBe(true)
      expect(split.frontmatterError).not.toBeNull()
      expect(meta).toEqual({ title: 'Recovered Plan', status: 'in progress' })
      expect(plan.frontmatter).toBeNull()
      expect(plan.data.status).toBe('in progress')
      expect(plan.data.branchName).toBe('feature/recover')
    })
  })
})
