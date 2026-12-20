import { describe, expect, it } from 'bun:test'
import {
  BlameArtifact,
  ImportedArtifact,
  PlanArtifact,
  ProgressLogArtifact,
  RegressionArtifact,
  ReviewArtifact,
  RootCauseArtifact,
  VerificationArtifact,
  parseArtifactMarkdownMeta,
  splitLeadingFrontmatter,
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
  describe('given a frontmatter-backed PLAN.md document with sibling logs.txt', () => {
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

    it('when parsed, then validated frontmatter and parsed fields match expected values without requiring an H1 heading', () => {
      // Act
      const doc = PlanArtifact.parse({
        slug: '261219-yaml-frontmatter',
        planMd,
      })

      // Assert
      expect(doc.frontmatter).toEqual({
        title: 'Explicit Frontmatter Plan Title',
        status: 'in progress',
        branch: 'feature/diff-386',
        issue: 'DIFF-386',
      })
      expect(doc.data.title).toBe('Explicit Frontmatter Plan Title')
      expect(doc.data.status).toBe('in progress')
      expect(doc.data.branchName).toBe('feature/diff-386')
      expect(doc.data.issueRef).toBe('DIFF-386')
      expect(doc.data.phasesTotal).toBe(1)
      expect(doc.data.tasksTotal).toBe(2)
      expect(doc.data.tasksCompleted).toBe(1)
      expect(doc.data.validationTasksTotal).toBe(1)
      expect(doc.data.validationTasksCompleted).toBe(0)
    })
    it('when body starts with a horizontal rule divider after frontmatter, then body sections are preserved without re-stripping', () => {
      // Arrange
      const planMd = [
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
      const doc = PlanArtifact.parse({ slug: '261219-thematic-break', planMd })

      // Assert
      expect(doc.data.title).toBe('Plan With Thematic Break')
      expect(doc.data.status).toBe('in progress')
      expect(doc.data.phasesTotal).toBe(1)
      expect(doc.data.tasksTotal).toBe(1)
      expect(doc.data.tasksCompleted).toBe(1)
    })
  })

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
      expect(doc.data.title).toBe('PR #45 YAML frontmatter')
      expect(doc.data.revision).toBe('def5678')
      expect(doc.data.intent).toBe('DIFF-386 YAML frontmatter migration')
      expect(doc.data.reviewer).toBe('Claude Opus')
      expect(doc.data.mode).toBe('normal')
      expect(doc.data.changeRequestsOpen).toBe(1)
      expect(doc.data.findings).toEqual({ blocking: 0, consider: 1, note: 0, total: 1 })
    })
  })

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
      expect(doc.frontmatter).toEqual({
        title: 'Frontmatter status ignored by sync',
        status: 'completed',
        date: '2026-12-19',
        issue: 'DIFF-386',
        confidence: 'high',
        blamed_commit: 'deadbeef1234',
        originating_pr: 'https://github.com/difflab-io/difflab/pull/34',
        originating_flow_run: '261215-autospec',
        originating_author: 'difflab-bot',
      })
      expect(doc.data.title).toBe('Frontmatter status ignored by sync')
      expect(doc.data.confidence).toBe('high')
      expect(doc.data.blamedCommit).toBe('deadbeef1234')
      expect(doc.data.originatingPr).toBe('https://github.com/difflab-io/difflab/pull/34')
      expect(doc.data.affectedFiles).toEqual(['apps/difflab-cli/src/services/sync.ts'])
      expect(doc.hasAttribution()).toBe(true)
      expect(doc.isHighConfidence()).toBe(true)
    })
  })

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
  describe('given a frontmatter-backed ROOTCAUSE.md analysis report', () => {
    const rootCauseMd = [
      '---',
      'status: completed',
      'date: 2026-12-19',
      'issue: DIFF-386',
      'blame_artifact: .difflab/blames/261219-sync-status/BLAME.md',
      'originating_commit: 3b3dab58',
      'originating_pr: https://github.com/difflab-io/difflab/pull/34',
      'originating_ticket: DIFF-385',
      'originating_flow_or_plan: .difflab/plans/261215-difflab-templates/PLAN.md',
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
      expect(doc.data.issueRef).toBe('DIFF-386')
      expect(doc.data.blameArtifactPath).toBe('.difflab/blames/261219-sync-status/BLAME.md')
      expect(doc.data.originatingCommit).toBe('3b3dab58')
      expect(doc.data.originatingTicket).toBe('DIFF-385')
      expect(doc.data.recommendedScope).toBe('minimal-fix')
      expect(doc.shouldEscalate()).toBe(false)
      expect(doc.hasBlameLink()).toBe(true)
    })
  })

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
    it('when status is declared in YAML frontmatter, then frontmatter status takes precedence over body text', () => {
      // Arrange
      const content = [
        '---',
        'status: completed',
        '---',
        '',
        '# Frontmatter Plan',
        '',
        '- **Status:** draft',
      ].join('\n')

      // Act
      const meta = parseArtifactMarkdownMeta(content, 'fallback-slug')

      // Assert
      expect(meta).toEqual({ title: 'Frontmatter Plan', status: 'completed' })
    })

    it('when frontmatter omits status, then legacy body Status is extracted as fallback', () => {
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
      const meta = parseArtifactMarkdownMeta(content, 'fallback-slug')
      const plan = PlanArtifact.parse({ slug: '261219-recover', planMd: content })

      // Assert
      expect(split.hasFrontmatter).toBe(true)
      expect(split.rawFrontmatter).toBeNull()
      expect(split.frontmatterError).not.toBeNull()
      expect(meta).toEqual({ title: 'Recovered Plan', status: 'in progress' })
      expect(plan.frontmatter).toBeNull()
      expect(plan.data.status).toBe('in progress')
      expect(plan.data.branchName).toBe('feature/recover')
    })
  })
})

describe('VerificationArtifact', () => {
  describe('given a frontmatter-backed verification report with inspected evidence entries', () => {
    const raw = [
      '---',
      'title: Phase 1 verification',
      'verdict: pass',
      'target: phase-1',
      'revision: abc1234',
      'verifier: Gemini Neon',
      '---',
      '',
      '# Verification: Phase 1 verification',
      '',
      '## Evidence',
      '',
      '### Valid invite creates membership',
      '',
      '- **Artifact:** [invite-before-after.json](./artifacts/phase-1/invite-before-after.json)',
      '- **Source:** bdd (e2e/api/invitations.spec.ts — "accepting an invitation creates membership once")',
      '- **Methodology:** Outside-in test logs + service debug logs (live API and Postgres)',
      '- **Observed:**',
      '  - Before acceptance, zero memberships exist.',
      '  - First call returned HTTP 201 and second call returned HTTP 409.',
      '',
      '### Banner renders project name',
      '',
      '- **Artifact:** [banner.png](./artifacts/phase-1/banner.png)',
      '- **Source:** supplemental',
      '- **Methodology:** Live browser UI screenshot (headless Chromium)',
      '- **Observed:** Screenshot displays Join Project Atlas with enabled accept button.',
      '',
      '## Issues and Limits',
      '',
      '- None.',
      '',
      '## Verdict',
      '',
      'Pass. Both artifacts were inspected directly.',
    ].join('\n')

    it('when parsed, then isPassed and hasInspectedArtifacts are true with extracted paths and counts', () => {
      // Act
      const doc = VerificationArtifact.parse({ slug: 'phase-1-evidence', reportMd: raw })

      // Assert
      expect(doc.frontmatter).toEqual({
        title: 'Phase 1 verification',
        verdict: 'pass',
        target: 'phase-1',
        revision: 'abc1234',
        verifier: 'Gemini Neon',
      })
      expect(doc.isPassed()).toBe(true)
      expect(doc.hasInspectedArtifacts()).toBe(true)
      expect(doc.hasIssues()).toBe(false)
      expect(doc.data.artifactsInspectedCount).toBe(2)
      expect(doc.data.supplementalCount).toBe(1)
      expect(doc.data.evidence[0]?.source).toBe('bdd')
      expect(doc.data.evidence[0]?.sourceDetail).toBe(
        'e2e/api/invitations.spec.ts — "accepting an invitation creates membership once"',
      )
      expect(doc.data.evidence[0]?.methodology).toBe(
        'Outside-in test logs + service debug logs (live API and Postgres)',
      )
      expect(doc.data.evidence[0]?.observed).toBe(
        'Before acceptance, zero memberships exist. First call returned HTTP 201 and second call returned HTTP 409.',
      )
      expect(doc.data.evidence[1]?.source).toBe('supplemental')
      expect(doc.data.evidence[1]?.sourceDetail).toBeNull()
      expect(doc.data.evidence[1]?.methodology).toBe(
        'Live browser UI screenshot (headless Chromium)',
      )
      expect(doc.data.artifactPaths).toEqual([
        './artifacts/phase-1/invite-before-after.json',
        './artifacts/phase-1/banner.png',
      ])
    })
  })

  describe('given a verification report claiming pass without inspected evidence', () => {
    const raw = [
      '---',
      'title: Empty pass claim',
      'verdict: pass',
      'target: phase-1',
      'revision: abc1234',
      'verifier: Gemini Neon',
      '---',
      '',
      '# Verification: Empty pass claim',
      '',
      '## Evidence',
      '',
      '### Uninspected behavior',
      '',
      '- **Artifact:** [{{artifact-name}}]({{relative-artifact-path}})',
      '- **Source:** bdd',
      '- **Observed:** {{Concrete details observed}}',
      '',
      '## Issues and Limits',
      '',
      '- None.',
    ].join('\n')

    it('when parsed, then isPassed and hasInspectedArtifacts are false', () => {
      // Act
      const doc = VerificationArtifact.parse({ reportMd: raw })

      // Assert
      expect(doc.data.verdict).toBe('pass')
      expect(doc.data.artifactsInspectedCount).toBe(0)
      expect(doc.hasInspectedArtifacts()).toBe(false)
      expect(doc.isPassed()).toBe(false)
    })
  })

  describe('given a failed or blocked verification report with recorded issues', () => {
    const raw = [
      '---',
      'title: Mocked suite failure',
      'verdict: fail',
      'target: review',
      'revision: def5678',
      'verifier: Gemini Neon',
      '---',
      '',
      '# Verification: Mocked suite failure',
      '',
      '## Evidence',
      '',
      '### Auth flow check',
      '',
      '- **Artifact:** [auth-test.log](./artifacts/review/auth-test.log)',
      '- **Source:** supplemental',
      '- **Observed:** Test mocked verifyToken and returned hardcoded ok without hitting parser.',
      '',
      '## Issues and Limits',
      '',
      '- Verification cheat: auth test mocks away the behavior under test.',
    ].join('\n')

    it('when parsed, then isPassed is false and hasIssues is true', () => {
      // Act
      const doc = VerificationArtifact.parse({ reportMd: raw })

      // Assert
      expect(doc.data.verdict).toBe('fail')
      expect(doc.isPassed()).toBe(false)
      expect(doc.hasInspectedArtifacts()).toBe(true)
      expect(doc.hasIssues()).toBe(true)
      expect(doc.data.issues).toEqual([
        'Verification cheat: auth test mocks away the behavior under test.',
      ])
    })
  })

  describe('given malformed YAML frontmatter in a verification report', () => {
    const raw = ['---', 'verdict: [broken', '---', '', '# Verification: Broken'].join('\n')

    it('when parsed, then parsing degrades cleanly without throwing and isPassed is false', () => {
      // Act
      const doc = VerificationArtifact.parse({ reportMd: raw })

      // Assert
      expect(doc.frontmatter).toBeNull()
      expect(doc.data.verdict).toBeNull()
      expect(doc.isPassed()).toBe(false)
    })
  })
})

describe('RegressionArtifact', () => {
  describe('given a frontmatter-backed regression report with scope and inspected evidence', () => {
    const raw = [
      '---',
      'title: PR #37 baseline regression',
      'verdict: pass',
      'target: review',
      'revision: 5234f81',
      'verifier: Gemini Neon',
      'scope_source: mixed',
      '---',
      '',
      '# Regression: PR #37 baseline regression',
      '',
      '## Scope',
      '',
      '- Selected from e2e suite: live browser inbox rendering.',
      '- Inferred from app routes: read-only tab snapshots against isolated local store.',
      '',
      '## Evidence',
      '',
      '### Read-only tab snapshots',
      '',
      '- **Artifact:** [tab-plans.png](./artifacts/review/tab-plans.png)',
      '- **Source:** supplemental (headless Chromium against isolated store)',
      '- **Methodology:** Live browser read-only tab snapshots (no mocks)',
      '- **Observed:**',
      '  - Plans, Reviews, Flows, and Metrics tabs all load cleanly.',
      '  - Zero console or hydration errors occurred.',
      '',
      '## Issues and Limits',
      '',
      '- None.',
      '',
      '## Verdict',
      '',
      'Pass. All baseline checks passed.',
    ].join('\n')

    it('when parsed, then scopeSource, scopeItems, evidence, and isPassed are extracted', () => {
      // Act
      const doc = RegressionArtifact.parse({ slug: 'review-regression', reportMd: raw })

      // Assert
      expect(doc.frontmatter?.scope_source).toBe('mixed')
      expect(doc.data.scopeSource).toBe('mixed')
      expect(doc.data.scopeItems).toEqual([
        'Selected from e2e suite: live browser inbox rendering.',
        'Inferred from app routes: read-only tab snapshots against isolated local store.',
      ])
      expect(doc.data.evidence[0]?.methodology).toBe(
        'Live browser read-only tab snapshots (no mocks)',
      )
      expect(doc.data.evidence[0]?.observed).toBe(
        'Plans, Reviews, Flows, and Metrics tabs all load cleanly. Zero console or hydration errors occurred.',
      )
      expect(doc.isPassed()).toBe(true)
      expect(doc.hasInspectedArtifacts()).toBe(true)
      expect(doc.hasIssues()).toBe(false)
    })
  })

  describe('given a regression report claiming pass without declared scope items', () => {
    const raw = [
      '---',
      'title: Empty scope claim',
      'verdict: pass',
      'target: phase-1',
      'revision: 5234f81',
      'verifier: Gemini Neon',
      'scope_source: e2e-suite',
      '---',
      '',
      '# Regression: Empty scope claim',
      '',
      '## Scope',
      '',
      '- {{Core baseline check}}',
      '',
      '## Evidence',
      '',
      '### Smoke flow',
      '',
      '- **Artifact:** [smoke.txt](./artifacts/phase-1/smoke.txt)',
      '- **Source:** bdd (e2e/smoke.spec.ts)',
      '- **Methodology:** Live CLI output',
      '- **Observed:** Exits 0 cleanly.',
    ].join('\n')

    it('when parsed, then isPassed is false because scopeItems is empty', () => {
      // Act
      const doc = RegressionArtifact.parse({ reportMd: raw })

      // Assert
      expect(doc.data.scopeItems).toEqual([])
      expect(doc.isPassed()).toBe(false)
    })
  })
})
