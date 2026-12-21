import { describe, expect, it } from 'bun:test'
import { ReviewArtifact } from '../index.js'

// Tests -----------------------------------------------------------------------
describe('ReviewArtifact', () => {
  describe('given a frontmatter-backed REVIEW.md document', () => {
    const reviewMd = [
      '---',
      "title: 'PR #45 YAML frontmatter'",
      'revision: def5678',
      'intent: DIFF-386 YAML frontmatter migration',
      'reviewer: Claude Opus',
      'mode: normal',
      '---',
      '',
      '## Change Requests',
      '',
      '### libs/difflab-templates/src/markdown.ts:10 — handle malformed YAML',
      '- **Status:** open',
      '',
      '## Findings',
      '',
      '| Severity | Location | Evidence and impact | Required change or question |',
      '| --- | --- | --- | --- |',
      '| consider | libs/difflab-templates/src/markdown.ts:10 | Malformed YAML | Catch parse errors |',
    ].join('\n')

    it('when parsed, then validated frontmatter and findings counts are extracted', () => {
      // Act
      const doc = ReviewArtifact.parse({ reviewMd })

      // Assert
      expect(doc.frontmatter).toEqual({
        title: 'PR #45 YAML frontmatter',
        revision: 'def5678',
        intent: 'DIFF-386 YAML frontmatter migration',
        reviewer: 'Claude Opus',
        mode: 'normal',
      })
      expect(doc.data.changeRequestsOpen).toBe(1)
      expect(doc.data.findings).toEqual({ blocking: 0, consider: 1, note: 0, total: 1 })
    })
  })

  describe('given a legacy REVIEW.md document with open and resolved change requests', () => {
    const reviewMd = [
      '# Review: PR #42 extract difflab-templates',
      '',
      '- **Revision:** abc1234',
      '- **Intent:** DIFF-385 shared template library',
      '- **Reviewer:** Claude Opus',
      '- **Mode:** adversarial',
      '',
      '## Change Requests',
      '',
      '### libs/difflab-templates/src/service.ts:44 — avoid symlink race',
      '- **Status:** open',
      '',
      '### libs/difflab-templates/src/markdown.ts:12 — handle CRLF',
      '- **Status:** resolved',
      '',
      '## Findings',
      '',
      '| Severity | Location | Evidence and impact | Required change or question |',
      '| --- | --- | --- | --- |',
      '| **blocking** | libs/difflab-templates/src/service.ts:44 | Symlink race | Use O_NOFOLLOW |',
      '| `consider` | libs/difflab-templates/src/markdown.ts:12 | CRLF handling | Fixed |',
      '| note | docs/architecture/difflab-templates/index.md:10 | Minor clarity | Optional |',
    ].join('\n')

    it('when parsed, then review metadata, request states, and severity counts are extracted', () => {
      // Act
      const doc = ReviewArtifact.parse({ reviewMd })

      // Assert
      expect(doc.data.title).toBe('PR #42 extract difflab-templates')
      expect(doc.data.mode).toBe('adversarial')
      expect(doc.data.changeRequestsTotal).toBe(2)
      expect(doc.data.changeRequestsOpen).toBe(1)
      expect(doc.data.changeRequestsResolved).toBe(1)
      expect(doc.data.findings).toEqual({ blocking: 1, consider: 1, note: 1, total: 3 })
      expect(doc.hasBlockingFindings()).toBe(true)
      expect(doc.hasOpenRequests()).toBe(true)
      expect(doc.isClean()).toBe(false)
    })
  })
})
