import { describe, expect, it } from 'bun:test'
import { BlameArtifact } from '../index.js'

// Tests -----------------------------------------------------------------------
describe('BlameArtifact', () => {
  describe('given a frontmatter-backed BLAME.md attribution report', () => {
    const blameMd = [
      '---',
      'title: Frontmatter status ignored by sync',
      'status: completed',
      'date: 2026-12-19',
      'issue: DIFF-386',
      'confidence: high',
      'blamed_commit: deadbeef1234',
      'originating_pr: https://github.com/difflab-io/difflab/pull/34',
      'originating_flow_run: 261215-autospec',
      'originating_author: difflab-bot',
      '---',
      '',
      '## Affected files and symbols',
      '',
      '- `apps/difflab-cli/src/services/sync.ts`: line 428',
    ].join('\n')

    it('when parsed, then validated frontmatter and attribution fields are extracted', () => {
      // Act
      const doc = BlameArtifact.parse({ blameMd })

      // Assert
      expect(doc.frontmatter?.confidence).toBe('high')
      expect(doc.data.blamedCommit).toBe('deadbeef1234')
      expect(doc.data.originatingFlowRunId).toBe('261215-autospec')
      expect(doc.hasAttribution()).toBe(true)
      expect(doc.isHighConfidence()).toBe(true)
    })
  })

  describe('given a legacy BLAME.md attribution report', () => {
    const blameMd = [
      '# Blame: Missing template lookup in CLI',
      '',
      '- **Status:** completed',
      '- **Confidence:** high',
      '- **Blamed commit:** deadbeef1234',
      '- **Originating PR:** https://github.com/difflab-io/difflab/pull/28',
    ].join('\n')

    it('when parsed, then legacy bullet metadata and attribution fields are extracted', () => {
      // Act
      const doc = BlameArtifact.parse({ blameMd })

      // Assert
      expect(doc.data.title).toBe('Missing template lookup in CLI')
      expect(doc.data.blamedCommit).toBe('deadbeef1234')
      expect(doc.data.originatingPr).toBe('https://github.com/difflab-io/difflab/pull/28')
      expect(doc.isHighConfidence()).toBe(true)
    })
  })
})
