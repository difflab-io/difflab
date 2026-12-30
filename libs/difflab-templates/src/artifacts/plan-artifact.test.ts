import { describe, expect, it } from 'bun:test'
import { PlanArtifact, ProgressLogArtifact } from '../index.js'

// Tests -----------------------------------------------------------------------
describe('ProgressLogArtifact', () => {
  describe('given progress log text with valid entries and malformed noise', () => {
    const raw = [
      '[261215 09:00:00]: Phase 1 started',
      'not a valid log line',
      '[260230 12:00:00]: impossible calendar date',
      '[261215 09:12:30]: Phase 1 complete',
    ].join('\n')

    it('when parsed, then valid entries, timestamps, duration, and skipped lines are extracted', () => {
      // Act
      const doc = ProgressLogArtifact.parse(raw)

      // Assert
      expect(doc.isEmpty()).toBe(false)
      expect(doc.entryCount()).toBe(2)
      expect(doc.data.timestamps).toEqual(['2026-12-15T09:00:00.000Z', '2026-12-15T09:12:30.000Z'])
      expect(doc.data.entries[0]).toEqual({
        timestampIso: '2026-12-15T09:00:00.000Z',
        rawTimestamp: '261215 09:00:00',
        message: 'Phase 1 started',
        lineNumber: 1,
        format: 'legacy',
      })
      expect(doc.data.durationMs).toBe(750_000)
      expect(doc.data.skippedLines).toBe(2)
    })
  })

  describe('given empty log text', () => {
    it('when parsed, then isEmpty() is true and timestamps are empty', () => {
      // Act
      const doc = ProgressLogArtifact.parse('   \n')

      // Assert
      expect(doc.isEmpty()).toBe(true)
      expect(doc.entryCount()).toBe(0)
      expect(doc.data.startedAt).toBeNull()
      expect(doc.data.endedAt).toBeNull()
      expect(doc.data.durationMs).toBeNull()
    })
  })
})

describe('PlanArtifact', () => {
  describe('given a frontmatter-backed PLAN.md document', () => {
    const planMd = [
      '---',
      'title: Explicit Frontmatter Plan Title',
      'status: in progress',
      'branch: feature/diff-386',
      'issue: DIFF-386',
      '---',
      '',
      '## Phases',
      '',
      '### Phase 1: Frontmatter parser',
      '- [x] Add yaml parsing',
      '- [ ] Add tests',
      '- [ ] Validation',
      '  - [ ] Run test suite',
    ].join('\n')

    it('when parsed, then validated frontmatter and counts are extracted without requiring an H1 heading', () => {
      // Act
      const doc = PlanArtifact.parse({ slug: '261219-yaml-frontmatter', planMd })

      // Assert
      expect(doc.frontmatter).toEqual({
        title: 'Explicit Frontmatter Plan Title',
        status: 'in progress',
        branch: 'feature/diff-386',
        issue: 'DIFF-386',
      })
      expect(doc.data.title).toBe('Explicit Frontmatter Plan Title')
      expect(doc.data.phasesTotal).toBe(1)
      expect(doc.data.tasksTotal).toBe(2)
      expect(doc.data.tasksCompleted).toBe(1)
      expect(doc.data.validationTasksTotal).toBe(1)
      expect(doc.data.validationTasksCompleted).toBe(0)
    })

    it('when body starts with a horizontal rule divider after frontmatter, then body sections stay intact', () => {
      // Arrange
      const withRule = [
        '---',
        'status: in progress',
        '---',
        '---',
        '# Plan With Thematic Break',
        '',
        '## Phases',
        '',
        '### Phase 1: Deliver',
        '- [x] Keep body intact',
        '---',
      ].join('\n')

      // Act
      const doc = PlanArtifact.parse({ slug: '261219-thematic-break', planMd: withRule })

      // Assert
      expect(doc.data.title).toBe('Plan With Thematic Break')
      expect(doc.data.tasksCompleted).toBe(1)
    })
  })

  describe('given a legacy PLAN.md document with sibling logs.txt', () => {
    const planMd = [
      '# Extract shared difflab-templates library',
      '',
      '- **Status:** in progress',
      '- **Branch:** feature/diff-385',
      '- **Issue:** [DIFF-385](https://linear.app/cloudvoyant/issue/DIFF-385)',
      '',
      '## Phases',
      '',
      '### Phase 1: Extract service',
      '- [x] Move templates',
      '- [x] Move service',
      '- [x] Validation',
      '  - [x] Run unit tests',
      '  - [x] Run lint',
      '',
      '### Phase 2: Add parsers',
      '- [x] Add plan parser',
      '- [ ] Add review parser',
      '- [ ] Validation',
      '  - [ ] Run round-trip tests',
    ].join('\n')
    const logsTxt = [
      '[261215 10:00:00]: Phase 1 started',
      '[261215 10:30:00]: Phase 1 complete',
    ].join('\n')

    it('when parsed, then metadata, task counts, and log timing are extracted', () => {
      // Act
      const doc = PlanArtifact.parse({ slug: '261215-difflab-templates', planMd, logsTxt })

      // Assert
      expect(doc.data.title).toBe('Extract shared difflab-templates library')
      expect(doc.data.issueRef).toBe('DIFF-385')
      expect(doc.data.phasesTotal).toBe(2)
      expect(doc.data.tasksTotal).toBe(4)
      expect(doc.data.tasksCompleted).toBe(3)
      expect(doc.data.validationTasksTotal).toBe(3)
      expect(doc.data.validationTasksCompleted).toBe(2)
      expect(doc.data.durationMs).toBe(1_800_000)
      expect(doc.hasIssue()).toBe(true)
      expect(doc.isComplete()).toBe(false)
      expect(doc.completionRatio()).toBeCloseTo(5 / 7)
    })
  })
})
