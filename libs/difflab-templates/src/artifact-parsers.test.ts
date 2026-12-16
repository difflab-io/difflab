import { describe, expect, it } from 'bun:test'
import {
  BlameArtifact,
  ImportedArtifact,
  PlanArtifact,
  ProgressLogArtifact,
  ReviewArtifact,
  RootCauseArtifact,
  parseArtifactMarkdownMeta,
} from './index.js'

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
      })
      expect(doc.data.startedAt).toBe('2026-12-15T09:00:00.000Z')
      expect(doc.data.endedAt).toBe('2026-12-15T09:12:30.000Z')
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
  describe('given a PLAN.md document with sibling logs.txt', () => {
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

    it('when parsed, then metadata, phase/task/validation counts, and log timing are extracted', () => {
      // Act
      const doc = PlanArtifact.parse({
        slug: '261215-difflab-templates',
        planMd,
        logsTxt,
      })

      // Assert
      expect(doc.data.title).toBe('Extract shared difflab-templates library')
      expect(doc.data.status).toBe('in progress')
      expect(doc.data.branchName).toBe('feature/diff-385')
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

describe('ReviewArtifact', () => {
  describe('given a REVIEW.md document with open and resolved change requests and findings', () => {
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
      '- **Request:** Check O_NOFOLLOW on install path.',
      '',
      '### libs/difflab-templates/src/markdown.ts:12 — handle CRLF',
      '- **Status:** resolved',
      '- **Request:** Split CRLF frontmatter lines.',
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
      expect(doc.data.revision).toBe('abc1234')
      expect(doc.data.intent).toBe('DIFF-385 shared template library')
      expect(doc.data.reviewer).toBe('Claude Opus')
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

describe('BlameArtifact', () => {
  describe('given a BLAME.md attribution report', () => {
    const blameMd = [
      '# Blame: Missing template lookup in CLI',
      '',
      '- **Status:** completed',
      '- **Date:** 2026-12-15',
      '- **Issue:** DIFF-385',
      '- **Confidence:** high',
      '- **Blamed commit:** deadbeef1234',
      '- **Originating PR:** https://github.com/difflab-io/difflab/pull/28',
      '- **Originating flow run:** 261213-autospec',
      '- **Originating author:** difflab-bot',
      '',
      '## Affected files and symbols',
      '',
      '- `libs/difflab-templates/src/service.ts`: line 80, scaffoldFromTemplate',
      '- `apps/difflab-cli/src/cli.ts`: line 410, templates list',
    ].join('\n')

    it('when parsed, then attribution fields, affected files, and helper flags are extracted', () => {
      // Act
      const doc = BlameArtifact.parse({ blameMd })

      // Assert
      expect(doc.data.title).toBe('Missing template lookup in CLI')
      expect(doc.data.status).toBe('completed')
      expect(doc.data.date).toBe('2026-12-15')
      expect(doc.data.issueRef).toBe('DIFF-385')
      expect(doc.data.confidence).toBe('high')
      expect(doc.data.blamedCommit).toBe('deadbeef1234')
      expect(doc.data.originatingPr).toBe('https://github.com/difflab-io/difflab/pull/28')
      expect(doc.data.originatingFlowRunId).toBe('261213-autospec')
      expect(doc.data.originatingAuthor).toBe('difflab-bot')
      expect(doc.data.affectedFiles).toEqual([
        'libs/difflab-templates/src/service.ts',
        'apps/difflab-cli/src/cli.ts',
      ])
      expect(doc.hasAttribution()).toBe(true)
      expect(doc.isHighConfidence()).toBe(true)
    })
  })
})

describe('RootCauseArtifact', () => {
  describe('given a ROOTCAUSE.md analysis report', () => {
    const rootCauseMd = [
      '# Root cause: Vite build fails on Bun text import attributes',
      '',
      '- **Status:** completed',
      '- **Date:** 2026-12-15',
      '- **Issue:** DIFF-385',
      '- **Blame artifact:** .difflab/blames/261215-vite-import/BLAME.md',
      '- **Originating commit:** 03c89f97',
      '- **Originating PR:** https://github.com/difflab-io/difflab/pull/28',
      '- **Originating ticket:** DIFF-368',
      '- **Originating flow / plan:** .difflab/plans/261208-flow-metrics/PLAN.md',
      '- **Recommended scope:** escalate-to-autospec',
      '',
      '## Verification criteria',
      '',
      '- `mise run //apps/difflab-web:build` succeeds with zero Bun-only import errors.',
      '- `mise run //libs/difflab-templates:test` passes all round-trip specs.',
    ].join('\n')

    it('when parsed, then provenance links, escalation scope, and criteria are extracted', () => {
      // Act
      const doc = RootCauseArtifact.parse({ rootCauseMd })

      // Assert
      expect(doc.data.title).toBe('Vite build fails on Bun text import attributes')
      expect(doc.data.issueRef).toBe('DIFF-385')
      expect(doc.data.blameArtifactPath).toBe('.difflab/blames/261215-vite-import/BLAME.md')
      expect(doc.data.originatingCommit).toBe('03c89f97')
      expect(doc.data.originatingPr).toBe('https://github.com/difflab-io/difflab/pull/28')
      expect(doc.data.originatingTicket).toBe('DIFF-368')
      expect(doc.data.originatingFlowOrPlan).toBe('.difflab/plans/261208-flow-metrics/PLAN.md')
      expect(doc.data.recommendedScope).toBe('escalate-to-autospec')
      expect(doc.data.verificationCriteria).toHaveLength(2)
      expect(doc.shouldEscalate()).toBe(true)
      expect(doc.hasBlameLink()).toBe(true)
    })
  })
})

describe('ImportedArtifact', () => {
  describe('given a legacy artifact wrapped with frontmatter provenance', () => {
    const markdown = [
      '---',
      'imported: true',
      'imported_from: codevoyant',
      "legacy_source: '~/.codevoyant/plans/260401-sync.md'",
      'legacy_repo: difflab',
      'legacy_slug: 260401-sync',
      'legacy_date: 2026-04-01T10:00:00Z',
      'imported_at: 2026-12-15T12:00:00Z',
      '---',
      '',
      '# Legacy Sync Plan',
      '',
      '## Compatibility notes',
      '',
      '- Missing original logs.txt timestamps',
      '- Converted checkbox indentation',
      '',
      '## Original content',
      '',
      'Original verbatim body text.',
    ].join('\n')

    it('when parsed, then frontmatter provenance, compatibility notes, and original content are extracted', () => {
      // Act
      const doc = ImportedArtifact.parse({ markdown })

      // Assert
      expect(doc.data.title).toBe('Legacy Sync Plan')
      expect(doc.data.imported).toBe(true)
      expect(doc.data.importedFrom).toBe('codevoyant')
      expect(doc.data.legacySource).toBe('~/.codevoyant/plans/260401-sync.md')
      expect(doc.data.legacyRepo).toBe('difflab')
      expect(doc.data.legacySlug).toBe('260401-sync')
      expect(doc.data.legacyDate).toBe('2026-04-01T10:00:00Z')
      expect(doc.data.importedAt).toBe('2026-12-15T12:00:00Z')
      expect(doc.data.compatibilityNotes).toEqual([
        'Missing original logs.txt timestamps',
        'Converted checkbox indentation',
      ])
      expect(doc.data.originalContent).toBe('Original verbatim body text.')
      expect(doc.hasCompatibilityNotes()).toBe(true)
      expect(doc.hasLegacySource()).toBe(true)
    })
  })
})

describe('parseArtifactMarkdownMeta', () => {
  describe('given Markdown with leading YAML frontmatter', () => {
    it('when parsed, then H1 title and Status are extracted from the body after frontmatter', () => {
      // Arrange
      const content = [
        '---',
        'imported: true',
        '---',
        '',
        '# Frontmatter Plan',
        '',
        '- **Status:** completed',
      ].join('\n')

      // Act
      const meta = parseArtifactMarkdownMeta(content, 'fallback-slug')

      // Assert
      expect(meta).toEqual({ title: 'Frontmatter Plan', status: 'completed' })
    })
  })
})
