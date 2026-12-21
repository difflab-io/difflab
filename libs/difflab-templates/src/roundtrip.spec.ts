import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDirectory } from 'utils/testx'
import {
  BlameArtifact,
  FlowArtifact,
  ImportedArtifact,
  PlanArtifact,
  RegressionArtifact,
  ReviewArtifact,
  RootCauseArtifact,
  VerificationArtifact,
  baseArtifactFrontmatterSchema,
  parseArtifactMarkdownMeta,
  parseFrontmatter,
  splitLeadingFrontmatter,
} from './index.js'
import { TemplateService } from './service.js'
import { embeddedSource } from './source.js'

// Setup -----------------------------------------------------------------------
let directory: Awaited<ReturnType<typeof createTempDirectory>>
let home: string
let cwd: string
let service: TemplateService

beforeEach(async () => {
  directory = await createTempDirectory('difflab-roundtrip-')
  home = join(directory.path, 'home')
  cwd = join(directory.path, 'work')
  await mkdir(home)
  await mkdir(cwd)
  service = new TemplateService({ home })
})

// Tests -----------------------------------------------------------------------
describe('scaffold -> parse round-trip parity', () => {
  describe('given freshly scaffolded native and imported templates with unfilled placeholders', () => {
    it('when all seven migrated templates are scaffolded, then every leading YAML frontmatter block parses with zero YAML errors and zero leaked placeholders', async () => {
      // Arrange
      const cases = [
        {
          template: 'flow-instance',
          dir: 'flows/261219-f1',
          file: 'FLOW.md',
          parse: (raw: string) => FlowArtifact.parse({ slug: '261219-f1', flowMd: raw }),
        },
        {
          template: 'imported-flow',
          dir: 'flows/261219-f2',
          file: 'FLOW.md',
          parse: (raw: string) => FlowArtifact.parse({ slug: '261219-f2', flowMd: raw }),
        },
        {
          template: 'spec-driven-plan',
          dir: 'plans/261219-p1',
          file: 'PLAN.md',
          parse: (raw: string) => PlanArtifact.parse({ slug: '261219-p1', planMd: raw }),
        },
        {
          template: 'code-review',
          dir: 'reviews/261219-r1',
          file: 'REVIEW.md',
          parse: (raw: string) => ReviewArtifact.parse({ slug: '261219-r1', reviewMd: raw }),
        },
        {
          template: 'blame-report',
          dir: 'blames/261219-b1',
          file: 'BLAME.md',
          parse: (raw: string) => BlameArtifact.parse({ slug: '261219-b1', blameMd: raw }),
        },
        {
          template: 'root-cause',
          dir: 'rootcauses/261219-rc1',
          file: 'ROOTCAUSE.md',
          parse: (raw: string) => RootCauseArtifact.parse({ slug: '261219-rc1', rootCauseMd: raw }),
        },
        {
          template: 'imported-artifact',
          dir: 'plans/261219-i1',
          file: 'PLAN.md',
          parse: (raw: string) => ImportedArtifact.parse({ slug: '261219-i1', markdown: raw }),
        },
        {
          template: 'verification-report',
          dir: 'plans/261220-v1/evidence',
          file: 'phase-1-evidence.md',
          parse: (raw: string) =>
            VerificationArtifact.parse({ slug: 'phase-1-evidence', reportMd: raw }),
        },
        {
          template: 'regression-report',
          dir: 'plans/261220-v1/evidence',
          file: 'phase-1-regression.md',
          parse: (raw: string) =>
            RegressionArtifact.parse({ slug: 'phase-1-regression', reportMd: raw }),
        },
      ] as const

      // Act / Assert
      for (const entry of cases) {
        const path = await service.scaffoldFromTemplate(entry.template, cwd, entry.dir, entry.file)
        const raw = await readFile(path, 'utf8')
        const split = splitLeadingFrontmatter(raw)
        const doc = entry.parse(raw)

        expect(split.hasFrontmatter).toBe(true)
        expect(split.frontmatterError).toBeNull()
        expect(doc.frontmatter).not.toBeNull()
        for (const value of [
          ...collectStringValues(doc.frontmatter),
          ...collectStringValues(doc.data),
        ]) {
          expect(value).not.toMatch(/\{\{[^}]+\}\}/)
          expect(value).not.toMatch(/^\[[^\]()]+\]$/)
        }
      }
    })

    it('when ADR, PRD, exploration, and PoC templates and bundled examples are parsed, then YAML frontmatter parses with zero errors and zero leaked placeholders', async () => {
      // Arrange
      const documentTemplates = [
        { template: 'architecture-decision-record', dir: 'adr/0001-sample', file: 'ADR.md' },
        { template: 'product-requirements-document', dir: 'prd/sample', file: 'PRD.md' },
        { template: 'exploration-summary', dir: 'explore/sample', file: 'SUMMARY.md' },
        { template: 'exploration-research', dir: 'explore/sample/research', file: 'angle.md' },
        { template: 'exploration-proposal', dir: 'explore/sample/proposals', file: 'option.md' },
        { template: 'poc-readme', dir: 'poc/sample', file: 'README.md' },
      ] as const
      const frontmatterExamples = [
        'examples/plan-feature.md',
        'examples/plan-migration.md',
        'examples/review-change.md',
        'examples/adr-storage.md',
        'examples/prd-onboarding.md',
      ] as const

      // Act / Assert
      for (const entry of documentTemplates) {
        const path = await service.scaffoldFromTemplate(entry.template, cwd, entry.dir, entry.file)
        const raw = await readFile(path, 'utf8')
        const split = splitLeadingFrontmatter(raw)
        const fm = parseFrontmatter(raw, baseArtifactFrontmatterSchema)
        const meta = parseArtifactMarkdownMeta(raw, entry.template)

        expect(split.hasFrontmatter).toBe(true)
        expect(split.frontmatterError).toBeNull()
        expect(fm).not.toBeNull()
        expect(meta.title).toBe(entry.template)
        for (const value of [meta.title, meta.status].filter((v): v is string => v !== null)) {
          expect(value).not.toMatch(/\{\{[^}]+\}\}/)
          expect(value).not.toMatch(/^\[[^\]()]+\]$/)
        }
      }

      for (const exampleKey of frontmatterExamples) {
        const raw = await embeddedSource.read(exampleKey)
        const split = splitLeadingFrontmatter(raw)
        const fm = parseFrontmatter(raw, baseArtifactFrontmatterSchema)
        const meta = parseArtifactMarkdownMeta(raw, exampleKey)

        expect(split.hasFrontmatter).toBe(true)
        expect(split.frontmatterError).toBeNull()
        expect(fm).not.toBeNull()
        expect(typeof fm?.title).toBe('string')
        expect(meta.title).toBe(fm?.title ?? '')
      }
    })

    it('when flow-instance is scaffolded and parsed, then placeholders degrade cleanly without leaking tokens', async () => {
      // Arrange / Act
      const file = await service.scaffoldFromTemplate(
        'flow-instance',
        cwd,
        'flows/261215-autospec',
        'FLOW.md',
      )
      const doc = FlowArtifact.parse({
        slug: '261215-autospec',
        flowMd: await readFile(file, 'utf8'),
      })

      // Assert
      expect(doc.data.rawFlowName).toBe('autospec')
      expect(doc.data.rawStatus).toBe('in progress')
      expect(doc.data.flowRev).toBeNull()
      expect(doc.data.branchName).toBeNull()
      expect(doc.data.externalPrRef).toBeNull()
      expect(doc.data.importedFrom).toBeNull()
      expect(doc.isRunning()).toBe(true)
      expect(doc.isImported()).toBe(false)
    })

    it('when imported-flow is scaffolded and parsed, then placeholders degrade cleanly to null/empty defaults', async () => {
      // Arrange / Act
      const file = await service.scaffoldFromTemplate(
        'imported-flow',
        cwd,
        'flows/261215-autoblame',
        'FLOW.md',
      )
      const doc = FlowArtifact.parse({
        slug: '261215-autoblame',
        flowMd: await readFile(file, 'utf8'),
      })

      // Assert
      expect(doc.data.rawFlowName).toBe('autoblame')
      expect(doc.data.rawStatus).toBe('')
      expect(doc.data.branchName).toBeNull()
      expect(doc.data.externalPrRef).toBeNull()
      expect(doc.data.importedFrom).toBeNull()
      expect(doc.data.legacySourcePath).toBeNull()
      expect(doc.data.compatibilityNotes).toEqual([])
      expect(doc.data.stepsTotal).toBe(2)
      expect(doc.data.stepsCompleted).toBe(1)
    })

    it('when imported-artifact is scaffolded and parsed, then frontmatter placeholders degrade cleanly to null', async () => {
      // Arrange / Act
      const file = await service.scaffoldFromTemplate(
        'imported-artifact',
        cwd,
        'plans/261215-legacy',
        'PLAN.md',
      )
      const doc = ImportedArtifact.parse({
        slug: '261215-legacy',
        markdown: await readFile(file, 'utf8'),
      })

      // Assert
      expect(doc.data.title).toBe('261215-legacy')
      expect(doc.data.imported).toBe(true)
      expect(doc.data.importedFrom).toBeNull()
      expect(doc.data.legacySource).toBeNull()
      expect(doc.data.legacyRepo).toBeNull()
      expect(doc.data.legacySlug).toBeNull()
      expect(doc.data.compatibilityNotes).toEqual([])
      expect(doc.data.originalContent).toBe('')
      expect(doc.hasLegacySource()).toBe(false)
    })

    it('when blame-report and root-cause are scaffolded and parsed, then optional links degrade to null', async () => {
      // Arrange / Act
      const blameFile = await service.scaffoldFromTemplate(
        'blame-report',
        cwd,
        'blames/261215-regression',
        'BLAME.md',
      )
      const rootCauseFile = await service.scaffoldFromTemplate(
        'root-cause',
        cwd,
        'rootcauses/261215-regression',
        'ROOTCAUSE.md',
      )
      const blame = BlameArtifact.parse({
        slug: '261215-regression',
        blameMd: await readFile(blameFile, 'utf8'),
      })
      const rootCause = RootCauseArtifact.parse({
        slug: '261215-regression',
        rootCauseMd: await readFile(rootCauseFile, 'utf8'),
      })

      // Assert
      expect(blame.data.status).toBe('in progress')
      expect(blame.data.confidence).toBeNull()
      expect(blame.data.blamedCommit).toBeNull()
      expect(blame.data.affectedFiles).toEqual([])
      expect(blame.hasAttribution()).toBe(false)

      expect(rootCause.data.status).toBe('in progress')
      expect(rootCause.data.blameArtifactPath).toBeNull()
      expect(rootCause.data.recommendedScope).toBeNull()
      expect(rootCause.data.verificationCriteria).toEqual([])
      expect(rootCause.shouldEscalate()).toBe(false)
    })

    it('when spec-driven-plan and code-review are scaffolded and parsed, then unfilled template items do not produce phantom counts', async () => {
      // Arrange / Act
      const planFile = await service.scaffoldFromTemplate(
        'spec-driven-plan',
        cwd,
        'plans/261215-draft',
        'PLAN.md',
      )
      const reviewFile = await service.scaffoldFromTemplate(
        'code-review',
        cwd,
        'reviews/261215-draft',
        'REVIEW.md',
      )
      const plan = PlanArtifact.parse({
        slug: '261215-draft',
        planMd: await readFile(planFile, 'utf8'),
      })
      const review = ReviewArtifact.parse({
        slug: '261215-draft',
        reviewMd: await readFile(reviewFile, 'utf8'),
      })

      // Assert
      expect(plan.data.status).toBe('draft')
      expect(plan.data.branchName).toBeNull()
      expect(plan.data.issueRef).toBeNull()
      expect(plan.data.tasksTotal).toBe(0)
      expect(plan.data.validationTasksTotal).toBe(0)

      expect(review.data.mode).toBeNull()
      expect(review.data.changeRequestsTotal).toBe(0)
      expect(review.data.findings.total).toBe(0)
      expect(review.isClean()).toBe(true)
    })
  })

  describe('given scaffolded templates populated with concrete native and imported values', () => {
    it('when flow-instance is filled with steps, PR handoff, and logs.txt, then FlowArtifact parses every field', async () => {
      // Arrange
      const file = await service.scaffoldFromTemplate(
        'flow-instance',
        cwd,
        'flows/261215-autospec-diff-385',
        'FLOW.md',
      )
      const raw = await readFile(file, 'utf8')
      const filled = raw
        .replace("'{{title}}'", "'Flow run: autospec'")
        .replace("'{{name}}'", 'autospec')
        .replace('{{name}}', 'autospec')
        .replace('status: in progress', 'status: completed')
        .replace("'{{definition-sha256}}'", 'eb88e37563a628773a7d701c4f71249e')
        .replace("'{{run-id}}'", '261215-autospec-diff-385')
        .replace("'{{git-branch-or-none}}'", 'feature/diff-385')
        .replace("'{{tracker-key-or-none}}'", 'DIFF-385')
        .replace("'{{full-pr-or-mr-url-or-none}}'", 'https://github.com/difflab-io/difflab/pull/41')
        .replace('{{input}}', 'DIFF-385 extract difflab-templates')
        .replace(
          '- [ ] 1. {{selected-step-id}} — {{resolved-handler}}',
          '- [x] 1. implement — plan go',
        )
        .replace(
          '  - Result/handoff: pending',
          '  - Result/handoff: branch=feature/diff-385 pr_url=https://github.com/difflab-io/difflab/pull/41',
        )
      await writeFile(file, filled, 'utf8')
      const logsTxt = [
        '[261215 11:00:00]: Step 1 started: implement',
        '[261215 11:05:00]: Step 1 complete: implement',
      ].join('\n')

      // Act
      const doc = FlowArtifact.parse({
        slug: '261215-autospec-diff-385',
        flowMd: await readFile(file, 'utf8'),
        logsTxt,
      })

      // Assert
      expect(doc.frontmatter).toMatchObject({
        title: 'Flow run: autospec',
        flow: 'autospec',
        status: 'completed',
        definition_sha256: 'eb88e37563a628773a7d701c4f71249e',
        run_id: '261215-autospec-diff-385',
        branch: 'feature/diff-385',
        issue: 'DIFF-385',
        pr: 'https://github.com/difflab-io/difflab/pull/41',
      })
      expect(doc.data.rawFlowName).toBe('autospec')
      expect(doc.data.rawStatus).toBe('completed')
      expect(doc.data.flowRev).toBe('eb88e37563a628773a7d701c4f71249e')
      expect(doc.data.branchName).toBe('feature/diff-385')
      expect(doc.data.externalIssueRef).toBe('DIFF-385')
      expect(doc.data.externalPrRef).toBe('https://github.com/difflab-io/difflab/pull/41')
      expect(doc.data.implementChecked).toBe(true)
      expect(doc.data.durationMs).toBe(300_000)
      expect(doc.isRunning()).toBe(false)
      expect(doc.hasPr()).toBe(true)
      expect(doc.completionRatio()).toBe(1)
    })

    it('when imported-flow is filled, then FlowArtifact parses imported provenance and timestamps', async () => {
      // Arrange
      const file = await service.scaffoldFromTemplate(
        'imported-flow',
        cwd,
        'flows/261001-autofix-diff-210',
        'FLOW.md',
      )
      const filled = (await readFile(file, 'utf8'))
        .replace("'{{title}}'", "'Flow run: autofix'")
        .replace("'{{canonical-flow-name}}'", 'autofix')
        .replace('{{canonical-flow-name}}', 'autofix')
        .replace("'{{Completed | Running | Failed | Cancelled}}'", 'Completed')
        .replace("'{{ISO-8601-UTC-start}}'", '2026-10-01T08:00:00Z')
        .replace("'{{ISO-8601-UTC-end-or-none}}'", '2026-10-01T08:25:00Z')
        .replace("'{{git-branch-or-none}}'", 'fix/diff-210')
        .replace("'{{tracker-key-or-none}}'", 'DIFF-210')
        .replace("'{{full-pr-or-mr-url-or-none}}'", 'https://github.com/difflab-io/difflab/pull/19')
        .replace("'{{short-source-slug}}'", 'codevoyant')
        .replace("'{{read-only-original-path}}'", "'~/.codevoyant/flows/261001-autofix.md'")
        .replace(
          "  - '{{normalizations-missing-fields-or-none}}'",
          '  - synthesized timestamps\n  - missing token count',
        )
      await writeFile(file, filled, 'utf8')

      // Act
      const doc = FlowArtifact.parse({
        slug: '261001-autofix-diff-210',
        flowMd: await readFile(file, 'utf8'),
      })

      // Assert
      expect(doc.data.rawFlowName).toBe('autofix')
      expect(doc.data.rawStatus).toBe('Completed')
      expect(doc.data.branchName).toBe('fix/diff-210')
      expect(doc.data.externalIssueRef).toBe('DIFF-210')
      expect(doc.data.externalPrRef).toBe('https://github.com/difflab-io/difflab/pull/19')
      expect(doc.data.importedFrom).toBe('codevoyant')
      expect(doc.data.legacySourcePath).toBe('~/.codevoyant/flows/261001-autofix.md')
      expect(doc.data.compatibilityNotes).toEqual(['synthesized timestamps', 'missing token count'])
      expect(doc.data.durationMs).toBe(1_500_000)
      expect(doc.isImported()).toBe(true)
    })

    it('when imported-artifact, blame-report, and root-cause are filled, then their parsers round-trip every structured field', async () => {
      // Arrange
      const importedFile = await service.scaffoldFromTemplate(
        'imported-artifact',
        cwd,
        'plans/261001-legacy-plan',
        'PLAN.md',
      )
      const filledImported = (await readFile(importedFile, 'utf8'))
        .replace("'{{title}}'", 'Legacy Plan Title')
        .replace('{{short-source-slug}}', 'diffpi')
        .replaceAll('{{read-only-original-path}}', '~/.difflab/diffpi/plans/261001.md')
        .replace('{{original-repo-name}}', 'difflab')
        .replace('{{original-slug}}', '261001-legacy-plan')
        .replace('{{ISO-8601-UTC}}', '2026-10-01T00:00:00Z')
        .replace('{{ISO-8601-UTC}}', '2026-12-15T10:00:00Z')
        .replace('{{title}}', 'Legacy Plan Title')
        .replace('{{normalizations-missing-fields-or-none}}', 'normalized header spacing')
        .replace('{{verbatim-source-markdown}}', 'Verbatim legacy markdown content.')
      await writeFile(importedFile, filledImported, 'utf8')

      const blameFile = await service.scaffoldFromTemplate(
        'blame-report',
        cwd,
        'blames/261215-parser-bug',
        'BLAME.md',
      )
      const filledBlame = (await readFile(blameFile, 'utf8'))
        .replace("'{{title}}'", 'Parser bug in backfill')
        .replace('{{title}}', 'Parser bug in backfill')
        .replace('status: in progress', 'status: completed')
        .replace("'{{YYYY-MM-DD}}'", '2026-12-15')
        .replace("'{{issue-key-or-url}}'", 'DIFF-385')
        .replace("'{{high | medium | low}}'", 'medium')
        .replace("'{{commit-sha-or-none}}'", '1234abcd')
        .replace("'{{pr-ref-or-none}}'", 'https://github.com/difflab-io/difflab/pull/28')
        .replace("'{{flow-run-id-or-none}}'", '261213-autospec')
        .replace("'{{author-or-bot-or-unknown}}'", 'alice')
        .replace('{{path/to/file.ts}}', 'libs/difflab-db/src/stores/backfill.ts')
      await writeFile(blameFile, filledBlame, 'utf8')

      const rootCauseFile = await service.scaffoldFromTemplate(
        'root-cause',
        cwd,
        'rootcauses/261215-parser-bug',
        'ROOTCAUSE.md',
      )
      const filledRootCause = (await readFile(rootCauseFile, 'utf8'))
        .replace("'{{title}}'", 'Duplicate regex parser drift')
        .replace('{{title}}', 'Duplicate regex parser drift')
        .replace('status: in progress', 'status: completed')
        .replace("'{{YYYY-MM-DD}}'", '2026-12-15')
        .replace("'{{issue-key-or-url}}'", 'DIFF-385')
        .replace("'{{path-to-BLAME.md-or-none}}'", '.difflab/blames/261215-parser-bug/BLAME.md')
        .replace("'{{commit-sha-or-unknown}}'", '1234abcd')
        .replace("'{{pr-ref-or-none}}'", 'https://github.com/difflab-io/difflab/pull/28')
        .replace("'{{ticket-key-or-none}}'", 'DIFF-368')
        .replace("'{{flow-or-plan-path-or-none}}'", '.difflab/flows/261213-autospec/FLOW.md')
        .replace("'{{minimal-fix | escalate-to-autospec}}'", 'minimal-fix')
        .replace(
          '{{Exact repository validation commands and observable assertions that prove the fix}}',
          'mise run //libs/difflab-templates:test passes',
        )
      await writeFile(rootCauseFile, filledRootCause, 'utf8')

      const planFile = await service.scaffoldFromTemplate(
        'spec-driven-plan',
        cwd,
        'plans/261219-yaml-frontmatter',
        'PLAN.md',
      )
      const filledPlan = (await readFile(planFile, 'utf8'))
        .replace("'{{title}}'", 'Move artifact metadata into YAML frontmatter')
        .replace('status: draft', 'status: in progress')
        .replace("'{{branch}}'", 'feature/diff-386')
        .replace("'{{issue-or-none}}'", 'DIFF-386')
        .replace('# [Outcome to deliver]', '# Move artifact metadata into YAML frontmatter')
        .replace('- [ ] [Task A]', '- [x] Implement YAML parser')
      await writeFile(planFile, filledPlan, 'utf8')

      const reviewFile = await service.scaffoldFromTemplate(
        'code-review',
        cwd,
        'reviews/261219-yaml-frontmatter',
        'REVIEW.md',
      )
      const filledReview = (await readFile(reviewFile, 'utf8'))
        .replace("'{{title}}'", "'PR #36 YAML frontmatter'")
        .replace("'{{commit-or-diff}}'", 'abc1234')
        .replace("'{{stated-objective-and-source}}'", 'DIFF-386 frontmatter migration')
        .replace("'{{actual-model-identity}}'", 'Claude Opus')
        .replace("'{{normal | adversarial}}'", 'normal')
        .replace('# Review: [change or pull request]', '# Review: PR #36 YAML frontmatter')
      await writeFile(reviewFile, filledReview, 'utf8')

      // Act
      const importedDoc = ImportedArtifact.parse({ markdown: await readFile(importedFile, 'utf8') })
      const blameDoc = BlameArtifact.parse({ blameMd: await readFile(blameFile, 'utf8') })
      const rootCauseDoc = RootCauseArtifact.parse({
        rootCauseMd: await readFile(rootCauseFile, 'utf8'),
      })
      const planDoc = PlanArtifact.parse({
        slug: '261219-yaml-frontmatter',
        planMd: await readFile(planFile, 'utf8'),
      })
      const reviewDoc = ReviewArtifact.parse({
        slug: '261219-yaml-frontmatter',
        reviewMd: await readFile(reviewFile, 'utf8'),
      })

      const verificationFile = await service.scaffoldFromTemplate(
        'verification-report',
        cwd,
        'plans/261220-verify/evidence',
        'phase-1-evidence.md',
      )
      const filledVerification = (await readFile(verificationFile, 'utf8'))
        .replace("'{{title}}'", "'Phase 1 template verification'")
        .replace("'{{pass | fail | blocked}}'", 'pass')
        .replace("'{{phase-or-review-target}}'", 'phase-1')
        .replace("'{{commit-sha-or-working-tree}}'", '5137cb4')
        .replace("'{{actual-model-identity}}'", 'Gemini Neon')
        .replace('{{title}}', 'Phase 1 template verification')
        .replace(
          '{{Acceptance criterion or behavior under test}}',
          'Scaffolded report parses cleanly',
        )
        .replace('{{artifact-name}}', 'templates-output.txt')
        .replace('{{relative-artifact-path}}', './artifacts/phase-1/templates-output.txt')
        .replace(
          /\{\{bdd[^}]+\}\}/,
          'bdd (e2e/cli/templates.spec.ts — "templates scaffold writes verification report")',
        )
        .replace(
          /\{\{Short plain phrase for how it ran[^}]+\}\}/,
          'Outside-in test logs + live CLI output (no mocks)',
        )
        .replace(
          /\{\{Short plain-English sentence or concise bullets stating what the artifact shows[^}]+\}\}/,
          'Logs show no report before, created report after CLI call.',
        )
        .replace(
          '{{Defect, verification cheat, low-value artifact, or inspection limit, or None.}}',
          'None.',
        )
      await writeFile(verificationFile, filledVerification, 'utf8')
      const verificationDoc = VerificationArtifact.parse({
        slug: 'phase-1-evidence',
        reportMd: await readFile(verificationFile, 'utf8'),
      })

      const regressionFile = await service.scaffoldFromTemplate(
        'regression-report',
        cwd,
        'plans/261220-verify/evidence',
        'phase-1-regression.md',
      )
      const filledRegression = (await readFile(regressionFile, 'utf8'))
        .replace("'{{title}}'", "'Phase 1 baseline regression'")
        .replace("'{{pass | fail | blocked}}'", 'pass')
        .replace("'{{phase-or-review-target}}'", 'phase-1')
        .replace("'{{commit-sha-or-working-tree}}'", '5234f81')
        .replace("'{{actual-model-identity}}'", 'Gemini Neon')
        .replace("'{{e2e-suite | capability-inference | mixed}}'", 'mixed')
        .replace('{{title}}', 'Phase 1 baseline regression')
        .replace(
          /\{\{Core baseline check[^}]+\}\}/,
          'Read-only UI tab snapshots against local store',
        )
        .replace('{{Core capability or baseline flow}}', 'UI tabs render cleanly')
        .replace('{{artifact-name}}', 'tab-plans.png')
        .replace('{{relative-artifact-path}}', './artifacts/phase-1/tab-plans.png')
        .replace(/\{\{bdd[^}]+\}\}/, 'supplemental (headless Chromium)')
        .replace(/\{\{Short plain phrase[^}]+\}\}/, 'Live browser tab snapshots (no mocks)')
        .replace(
          /\{\{Short plain-English sentence[^}]+\}\}/,
          'Plans, Reviews, Flows, and Metrics tabs render cleanly.',
        )
        .replace(/\{\{Regression defect[^}]+\}\}/, 'None.')
      await writeFile(regressionFile, filledRegression, 'utf8')
      const regressionDoc = RegressionArtifact.parse({
        slug: 'phase-1-regression',
        reportMd: await readFile(regressionFile, 'utf8'),
      })

      // Assert
      expect(importedDoc.frontmatter?.compatibility_notes).toEqual(['normalized header spacing'])
      expect(importedDoc.data.title).toBe('Legacy Plan Title')
      expect(importedDoc.data.importedFrom).toBe('diffpi')
      expect(importedDoc.data.legacySource).toBe('~/.difflab/diffpi/plans/261001.md')
      expect(importedDoc.data.compatibilityNotes).toEqual(['normalized header spacing'])
      expect(importedDoc.data.originalContent).toBe('Verbatim legacy markdown content.')

      expect(blameDoc.frontmatter?.confidence).toBe('medium')
      expect(blameDoc.data.title).toBe('Parser bug in backfill')
      expect(blameDoc.data.confidence).toBe('medium')
      expect(blameDoc.data.blamedCommit).toBe('1234abcd')
      expect(blameDoc.data.affectedFiles).toEqual(['libs/difflab-db/src/stores/backfill.ts'])
      expect(blameDoc.hasAttribution()).toBe(true)
      expect(blameDoc.isHighConfidence()).toBe(false)

      expect(rootCauseDoc.frontmatter?.recommended_scope).toBe('minimal-fix')
      expect(rootCauseDoc.data.title).toBe('Duplicate regex parser drift')
      expect(rootCauseDoc.data.recommendedScope).toBe('minimal-fix')
      expect(rootCauseDoc.data.verificationCriteria).toEqual([
        'mise run //libs/difflab-templates:test passes',
      ])
      expect(rootCauseDoc.shouldEscalate()).toBe(false)
      expect(rootCauseDoc.hasBlameLink()).toBe(true)

      expect(planDoc.frontmatter).toEqual({
        title: 'Move artifact metadata into YAML frontmatter',
        status: 'in progress',
        branch: 'feature/diff-386',
        issue: 'DIFF-386',
      })
      expect(planDoc.data.status).toBe('in progress')
      expect(planDoc.data.branchName).toBe('feature/diff-386')
      expect(planDoc.data.issueRef).toBe('DIFF-386')
      expect(planDoc.data.tasksTotal).toBe(1)
      expect(planDoc.data.tasksCompleted).toBe(1)

      expect(reviewDoc.frontmatter).toEqual({
        title: 'PR #36 YAML frontmatter',
        revision: 'abc1234',
        intent: 'DIFF-386 frontmatter migration',
        reviewer: 'Claude Opus',
        mode: 'normal',
      })
      expect(reviewDoc.data.title).toBe('PR #36 YAML frontmatter')
      expect(reviewDoc.data.mode).toBe('normal')

      expect(verificationDoc.frontmatter).toEqual({
        title: 'Phase 1 template verification',
        verdict: 'pass',
        target: 'phase-1',
        revision: '5137cb4',
        verifier: 'Gemini Neon',
      })
      expect(verificationDoc.isPassed()).toBe(true)
      expect(verificationDoc.hasInspectedArtifacts()).toBe(true)
      expect(verificationDoc.hasIssues()).toBe(false)
      expect(verificationDoc.data.evidence[0]?.source).toBe('bdd')
      expect(verificationDoc.data.evidence[0]?.sourceDetail).toBe(
        'e2e/cli/templates.spec.ts — "templates scaffold writes verification report"',
      )
      expect(verificationDoc.data.evidence[0]?.methodology).toBe(
        'Outside-in test logs + live CLI output (no mocks)',
      )
      expect(verificationDoc.data.artifactPaths).toEqual([
        './artifacts/phase-1/templates-output.txt',
      ])

      expect(regressionDoc.frontmatter?.scope_source).toBe('mixed')
      expect(regressionDoc.isPassed()).toBe(true)
      expect(regressionDoc.data.scopeItems).toEqual([
        'Read-only UI tab snapshots against local store',
      ])
      expect(regressionDoc.data.artifactPaths).toEqual(['./artifacts/phase-1/tab-plans.png'])
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await directory.cleanup()
})

// Helpers ---------------------------------------------------------------------
function collectStringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap((entry) => collectStringValues(entry))
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap((entry) => collectStringValues(entry))
  }
  return []
}
