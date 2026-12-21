import { describe, expect, it } from 'bun:test'
import { BlameArtifact, RootCauseArtifact } from '../index.js'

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
      expect(doc.data.affectedFiles).toEqual(['apps/difflab-cli/src/services/sync.ts'])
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
      '',
      '## Affected files and symbols',
      '',
      '- `libs/difflab-templates/src/service.ts`: line 80',
    ].join('\n')

    it('when parsed, then legacy bullet metadata and affected files are extracted', () => {
      // Act
      const doc = BlameArtifact.parse({ blameMd })

      // Assert
      expect(doc.data.title).toBe('Missing template lookup in CLI')
      expect(doc.data.blamedCommit).toBe('deadbeef1234')
      expect(doc.data.affectedFiles).toEqual(['libs/difflab-templates/src/service.ts'])
      expect(doc.isHighConfidence()).toBe(true)
    })
  })
})

describe('RootCauseArtifact', () => {
  describe('given a frontmatter-backed ROOTCAUSE.md report', () => {
    const rootCauseMd = [
      '---',
      'status: completed',
      'issue: DIFF-386',
      'blame_artifact: .difflab/blames/261219-sync-status/BLAME.md',
      'originating_commit: 3b3dab58',
      'recommended_scope: minimal-fix',
      '---',
      '',
      '# Root cause: Sync bypassed shared metadata parser',
      '',
      '## Verification criteria',
      '',
      '- `mise run //apps/difflab-cli:test` passes.',
    ].join('\n')

    it('when parsed, then validated frontmatter and provenance links are extracted', () => {
      // Act
      const doc = RootCauseArtifact.parse({ rootCauseMd })

      // Assert
      expect(doc.frontmatter?.recommended_scope).toBe('minimal-fix')
      expect(doc.data.title).toBe('Sync bypassed shared metadata parser')
      expect(doc.shouldEscalate()).toBe(false)
      expect(doc.hasBlameLink()).toBe(true)
    })
  })

  describe('given a legacy ROOTCAUSE.md report recommending escalation', () => {
    const rootCauseMd = [
      '# Root cause: Vite build fails on Bun text import attributes',
      '',
      '- **Status:** completed',
      '- **Blame artifact:** .difflab/blames/261215-vite-import/BLAME.md',
      '- **Recommended scope:** escalate-to-autospec',
      '',
      '## Verification criteria',
      '',
      '- `mise run //apps/difflab-web:build` succeeds.',
    ].join('\n')

    it('when parsed, then escalation flag and criteria are extracted', () => {
      // Act
      const doc = RootCauseArtifact.parse({ rootCauseMd })

      // Assert
      expect(doc.data.recommendedScope).toBe('escalate-to-autospec')
      expect(doc.data.verificationCriteria).toHaveLength(1)
      expect(doc.shouldEscalate()).toBe(true)
    })
  })
})
