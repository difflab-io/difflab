import { describe, expect, it } from 'bun:test'
import { VerificationArtifact } from '../index.js'

// Tests -----------------------------------------------------------------------
describe('VerificationArtifact', () => {
  describe('given a frontmatter-backed change verification report', () => {
    const raw = [
      '---',
      'title: Phase 1 verification',
      'verdict: pass',
      'kind: verification',
      'target: phase-1',
      'revision: abc1234',
      'verifier: Gemini Neon',
      'scope_source: acceptance-criteria',
      '---',
      '',
      '# Verification: Phase 1 verification',
      '',
      '## Evidence',
      '',
      'Any minor body deviation does not break frontmatter parsing.',
    ].join('\n')

    it('when parsed, then validated frontmatter and helper flags are extracted', () => {
      // Act
      const doc = VerificationArtifact.parse({ slug: 'phase-1-evidence', reportMd: raw })

      // Assert
      expect(doc.frontmatter).toEqual({
        title: 'Phase 1 verification',
        verdict: 'pass',
        kind: 'verification',
        target: 'phase-1',
        revision: 'abc1234',
        verifier: 'Gemini Neon',
        scope_source: 'acceptance-criteria',
      })
      expect(doc.isPassed()).toBe(true)
      expect(doc.isRegression()).toBe(false)
    })
  })

  describe('given a frontmatter-backed regression verification report', () => {
    const raw = [
      '---',
      'title: PR #37 baseline regression',
      'verdict: fail',
      'kind: regression',
      'target: review',
      'revision: def5678',
      'verifier: Gemini Neon',
      'scope_source: mixed',
      '---',
      '',
      '# Verification: PR #37 baseline regression',
    ].join('\n')

    it('when parsed, then isRegression is true and isPassed reflects the verdict', () => {
      // Act
      const doc = VerificationArtifact.parse({ slug: 'regression-testing', reportMd: raw })

      // Assert
      expect(doc.data.kind).toBe('regression')
      expect(doc.data.scopeSource).toBe('mixed')
      expect(doc.isRegression()).toBe(true)
      expect(doc.isPassed()).toBe(false)
    })
  })

  describe('given malformed YAML frontmatter', () => {
    it('when parsed, then parsing degrades cleanly without throwing', () => {
      // Act
      const doc = VerificationArtifact.parse({
        reportMd: ['---', 'verdict: [broken', '---', '', '# Verification: Broken'].join('\n'),
      })

      // Assert
      expect(doc.frontmatter).toBeNull()
      expect(doc.data.verdict).toBeNull()
      expect(doc.isPassed()).toBe(false)
    })
  })
})
