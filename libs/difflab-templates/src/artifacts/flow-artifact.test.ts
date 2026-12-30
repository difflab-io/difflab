import { describe, expect, it } from 'bun:test'
import {
  extractHandoffPrUrl,
  extractIssueRef,
  FlowArtifact,
  parseFlowArtifact,
  parseLogTimestamps,
  parseSlugDateIso,
} from '../index.js'

// Tests -----------------------------------------------------------------------
describe('parseFlowArtifact', () => {
  describe('given a frontmatter-backed native FLOW.md and logs.txt pair', () => {
    const flowMd = [
      '---',
      'title: DIFF-386 YAML frontmatter run',
      'flow: autospec',
      'status: completed',
      'definition: /Users/dev/.difflab/flows/autospec.md',
      'definition_sha256: eb88e37563a628773a7d701c4f71249e',
      'repository: /Users/dev/difflab',
      'run_id: 261219-autospec',
      'branch: feature/diff-386',
      'issue: DIFF-386',
      'pr: https://github.com/difflab-io/difflab/pull/36',
      '---',
      '',
      '## Steps',
      '',
      '- [x] 1. plan — plan new',
      '- [x] 2. implement — plan go',
      '- [ ] 3. merge — pr merge',
    ].join('\n')
    const logsTxt = ['[261219 10:00:00]: started flow', '[261219 10:15:30]: finished step 2'].join(
      '\n',
    )

    it('when parsed, then frontmatter title, flow, and step counts are extracted without requiring an H1 heading prefix', () => {
      // Act
      const doc = FlowArtifact.parse({
        slug: '261219-custom-slug',
        flowMd,
        logsTxt,
      })

      // Assert
      expect(doc.frontmatter).toMatchObject({
        title: 'DIFF-386 YAML frontmatter run',
        flow: 'autospec',
        status: 'completed',
        definition_sha256: 'eb88e37563a628773a7d701c4f71249e',
        run_id: '261219-autospec',
        branch: 'feature/diff-386',
        issue: 'DIFF-386',
        pr: 'https://github.com/difflab-io/difflab/pull/36',
      })
      expect(doc.data.title).toBe('DIFF-386 YAML frontmatter run')
      expect(doc.data.rawFlowName).toBe('autospec')
      expect(doc.data.rawStatus).toBe('completed')
      expect(doc.data.flowRev).toBe('eb88e37563a628773a7d701c4f71249e')
      expect(doc.data.branchName).toBe('feature/diff-386')
      expect(doc.data.externalIssueRef).toBe('DIFF-386')
      expect(doc.data.externalPrRef).toBe('https://github.com/difflab-io/difflab/pull/36')
      expect(doc.data.stepsTotal).toBe(3)
      expect(doc.data.stepsCompleted).toBe(2)
      expect(doc.data.implementChecked).toBe(true)
      expect(doc.data.durationMs).toBe(930_000)
    })

    it('when logsJsonl is provided alongside logsTxt, then logsJsonl UTC timestamps take precedence', () => {
      // Arrange
      const logsJsonl = [
        JSON.stringify({
          ts: '2026-12-19T14:00:00.000Z',
          msg: 'Step 1 started',
          level: 'info',
          phase: 'plan',
        }),
        JSON.stringify({
          ts: '2026-12-19T14:25:00.000Z',
          msg: 'Step 2 complete',
          level: 'info',
          phase: 'implement',
        }),
      ].join('\n')

      // Act
      const doc = FlowArtifact.parse({
        slug: '261219-custom-slug',
        flowMd,
        logsJsonl,
        logsTxt,
      })

      // Assert
      expect(doc.data.startedAt).toBe('2026-12-19T14:00:00.000Z')
      expect(doc.data.endedAt).toBe('2026-12-19T14:25:00.000Z')
      expect(doc.data.durationMs).toBe(1_500_000)
    })
  })

  describe('given a frontmatter-backed imported FLOW.md with YAML compatibility_notes list', () => {
    const flowMd = [
      '---',
      'status: Completed',
      'started: 2026-06-05T14:00:00Z',
      'ended: 2026-06-05T14:20:00Z',
      'branch: fix/clo-12',
      'issue: CLO-12',
      'pr: https://gitlab.com/acme/repo/-/merge_requests/42',
      'imported: true',
      'imported_from: codevoyant',
      "legacy_source: '~/.codevoyant/plans/260605-bug.md'",
      'compatibility_notes:',
      '  - missing token log',
      '  - estimated timestamps',
      '---',
      '',
      '# Flow run: autoblame',
    ].join('\n')

    it('when parsed, then imported provenance, YAML list notes, and timestamps match legacy parity', () => {
      // Act
      const doc = FlowArtifact.parse({
        slug: '260605-autoblame-clo-12',
        flowMd,
      })

      // Assert
      expect(doc.frontmatter?.imported).toBe(true)
      expect(doc.data.importedFrom).toBe('codevoyant')
      expect(doc.data.legacySourcePath).toBe('~/.codevoyant/plans/260605-bug.md')
      expect(doc.data.compatibilityNotes).toEqual(['missing token log', 'estimated timestamps'])
      expect(doc.data.externalPrRef).toBe('https://gitlab.com/acme/repo/-/merge_requests/42')
      expect(doc.data.externalIssueRef).toBe('CLO-12')
      expect(doc.data.branchName).toBe('fix/clo-12')
      expect(doc.data.durationMs).toBe(1_200_000)
      expect(doc.isImported()).toBe(true)
    })
  })

  describe('given a complete FLOW.md and logs.txt pair', () => {
    const flowMd = [
      '# Flow run: autospec',
      '- **Status:** completed',
      '- **Definition SHA-256:** deadbeef01234567',
      '- **Branch:** feature/diff-368-flow-metrics',
      '- [x] 1. plan — Result/handoff: plan written for DIFF-368',
      '- [x] 2. implement — Result/handoff: pr_url=https://github.com/difflab-io/difflab/pull/28',
      '- [ ] 3. merge',
    ].join('\n')
    const logsTxt = ['[261213 10:00:00]: started flow', '[261213 10:15:30]: finished step 2'].join(
      '\n',
    )

    describe('when parsed', () => {
      const parsed = parseFlowArtifact({
        slug: '261213-autospec-flow-metrics',
        flowMd,
        logsTxt,
      })

      it('then extracts flow metadata, links, and step counts', () => {
        expect(parsed.rawFlowName).toBe('autospec')
        expect(parsed.rawStatus).toBe('completed')
        expect(parsed.flowRev).toBe('deadbeef01234567')
        expect(parsed.branchName).toBe('feature/diff-368-flow-metrics')
        expect(parsed.externalPrRef).toBe('https://github.com/difflab-io/difflab/pull/28')
        expect(parsed.externalIssueRef).toBe('DIFF-368')
        expect(parsed.stepsTotal).toBe(3)
        expect(parsed.stepsCompleted).toBe(2)
        expect(parsed.implementChecked).toBe(true)
      })

      it('then derives timestamps and duration from logs.txt', () => {
        expect(parsed.startedAt).toBe('2026-12-13T10:00:00.000Z')
        expect(parsed.endedAt).toBe('2026-12-13T10:15:30.000Z')
        expect(parsed.durationMs).toBe(930_000)
      })
    })
  })

  describe('given an imported FLOW.md without logs.txt', () => {
    const flowMd = [
      '# Flow run: autoblame',
      '- **Status:** succeeded',
      '- **Started:** 2026-06-05T14:00:00Z',
      '- **Ended:** 2026-06-05T14:20:00Z',
      '- **Imported from:** codevoyant',
      '- **Legacy source:** ~/.codevoyant/plans/260605-bug.md',
      '- **Compatibility notes:** missing token log; estimated timestamps',
      '- **PR:** https://gitlab.com/acme/repo/-/merge_requests/42',
    ].join('\n')

    describe('when parsed', () => {
      const parsed = parseFlowArtifact({
        slug: '260605-autoblame-clo-12',
        flowMd,
      })

      it('then captures import metadata and fallback issue/PR links', () => {
        expect(parsed.importedFrom).toBe('codevoyant')
        expect(parsed.legacySourcePath).toBe('~/.codevoyant/plans/260605-bug.md')
        expect(parsed.compatibilityNotes).toEqual(['missing token log', 'estimated timestamps'])
        expect(parsed.externalPrRef).toBe('https://gitlab.com/acme/repo/-/merge_requests/42')
        expect(parsed.externalIssueRef).toBe('CLO-12')
        expect(parsed.durationMs).toBe(1_200_000)
      })
    })
  })
})

describe('artifact parsing helpers', () => {
  it('ignores technical prefixes when extracting issue references', () => {
    expect(extractIssueRef('Uses SHA-256 and UTF-8 for HTTP-2 with DIFF-386')).toBe('DIFF-386')
  })

  it('extracts handoff PR URLs only from handoff or PR metadata lines', () => {
    expect(
      extractHandoffPrUrl(
        'See https://github.com/org/repo/pull/1\n- **PR:** https://github.com/org/repo/pull/2',
      ),
    ).toBe('https://github.com/org/repo/pull/2')
  })

  it('parses valid log timestamps and skips malformed lines', () => {
    expect(parseLogTimestamps('[261213 08:05:01]: ok\nnoise\n[999999 99:99:99]: bad')).toEqual([
      '2026-12-13T08:05:01.000Z',
    ])
  })

  it('parses YYMMDD slug dates into noon UTC ISO strings', () => {
    expect(parseSlugDateIso('260419-autospec-test')).toBe('2026-04-19T12:00:00.000Z')
    expect(parseSlugDateIso('no-date-slug')).toBeNull()
  })

  it('exposes bound query methods on FlowArtifact.parse documents', () => {
    const doc = FlowArtifact.parse({
      slug: '261213-autospec-demo',
      flowMd: [
        '# Flow run: autospec',
        '- **Status:** running',
        '- **Imported from:** codevoyant',
        '- [x] 1. plan',
        '- [ ] 2. implement',
      ].join('\n'),
    })
    expect(doc.data.rawFlowName).toBe('autospec')
    expect(doc.isRunning()).toBe(true)
    expect(doc.isImported()).toBe(true)
    expect(doc.hasPr()).toBe(false)
    expect(doc.completionRatio()).toBe(0.5)
  })

  it('treats none and template placeholders as null optional fields', () => {
    const parsed = parseFlowArtifact({
      slug: '261215-autospec-demo',
      flowMd: [
        '# Flow run: {{canonical-flow-name}}',
        '- **Status:** {{Completed | Running | Failed | Cancelled}}',
        '- **Branch:** none',
        '- **Imported from:** {{short-source-slug}}',
        '- **Legacy source:** none',
        '- **Compatibility notes:** {{semicolon-separated-normalizations-and-missing-fields}}',
      ].join('\n'),
    })
    expect(parsed.rawFlowName).toBe('autospec')
    expect(parsed.rawStatus).toBe('')
    expect(parsed.branchName).toBeNull()
    expect(parsed.importedFrom).toBeNull()
    expect(parsed.legacySourcePath).toBeNull()
    expect(parsed.compatibilityNotes).toEqual([])
  })

  it('falls back to body Result/handoff PR URL when frontmatter pr is a non-URL placeholder like pending', () => {
    const flowMd = [
      '---',
      'status: completed',
      'pr: pending',
      '---',
      '',
      '# Flow run: autospec',
      '',
      '- [x] 1. remote-review — Result/handoff: pr_url=https://github.com/difflab-io/difflab/pull/36',
    ].join('\n')

    const doc = FlowArtifact.parse({ slug: '261219-autospec', flowMd })

    expect(doc.data.externalPrRef).toBe('https://github.com/difflab-io/difflab/pull/36')
    expect(extractHandoffPrUrl(flowMd)).toBe('https://github.com/difflab-io/difflab/pull/36')
  })

  it('skips branch = auto in earlier receives lines to extract the resolved handoff branch', () => {
    const parsed = parseFlowArtifact({
      slug: '261215-autospec-diff-385',
      flowMd: [
        '# Flow run: autospec',
        '- **Status:** completed',
        '- Receives: `input = "DIFF-385"`, `branch = "auto"`',
        '- Result/handoff: `checkout = { branch: "feature/diff-385" }`',
      ].join('\n'),
    })
    expect(parsed.branchName).toBe('feature/diff-385')
  })
})
