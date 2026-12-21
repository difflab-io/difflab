import { describe, expect, it } from 'bun:test'
import { RootCauseArtifact } from '../index.js'

// Tests -----------------------------------------------------------------------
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
    ].join('\n')

    it('when parsed, then escalation scope and blame link are extracted', () => {
      // Act
      const doc = RootCauseArtifact.parse({ rootCauseMd })

      // Assert
      expect(doc.data.recommendedScope).toBe('escalate-to-autospec')
      expect(doc.hasBlameLink()).toBe(true)
      expect(doc.shouldEscalate()).toBe(true)
    })
  })
})
