import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDirectory } from 'utils/testx'
import {
  BatchArtifact,
  BlameArtifact,
  FlowArtifact,
  HookArtifact,
  ImportedArtifact,
  PlanArtifact,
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
  describe('given freshly scaffolded templates with unfilled placeholders', () => {
    it('when artifact templates are scaffolded, then leading YAML frontmatter parses with zero leaked placeholders', async () => {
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
          template: 'batch-plan',
          dir: 'batches/261221-b1',
          file: 'BATCH.md',
          parse: (raw: string) => BatchArtifact.parse({ slug: '261221-b1', batchMd: raw }),
        },
        {
          template: 'hook-definition',
          dir: 'hooks/on-batch-create',
          file: 'HOOK.md',
          parse: (raw: string) => HookArtifact.parse({ slug: 'on-batch-create', hookMd: raw }),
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

    it('when document templates and bundled examples are parsed, then YAML frontmatter parses cleanly without leaking placeholders', async () => {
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
        'examples/verification-migration.md',
        'examples/verification-phase.md',
        'examples/verification-regression.md',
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
      }

      for (const exampleKey of frontmatterExamples) {
        const raw = await embeddedSource.read(exampleKey)
        const split = splitLeadingFrontmatter(raw)
        const fm = parseFrontmatter(raw, baseArtifactFrontmatterSchema)
        const meta = parseArtifactMarkdownMeta(raw, exampleKey)

        expect(split.hasFrontmatter).toBe(true)
        expect(split.frontmatterError).toBeNull()
        expect(fm).not.toBeNull()
        expect(meta.title).toBe(fm?.title ?? '')
      }
    })

    it('when plan and review templates are left unfilled, then placeholder items do not produce phantom counts', async () => {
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
      expect(plan.data.tasksTotal).toBe(0)
      expect(plan.data.validationTasksTotal).toBe(0)
      expect(review.data.changeRequestsTotal).toBe(0)
      expect(review.data.findings.total).toBe(0)
      expect(review.isClean()).toBe(true)
    })
  })

  describe('given populated flow and plan templates', () => {
    it('when flow-instance is filled with concrete metadata, then FlowArtifact round-trips all fields', async () => {
      // Arrange
      const file = await service.scaffoldFromTemplate(
        'flow-instance',
        cwd,
        'flows/261215-autospec',
        'FLOW.md',
      )
      const filled = (await readFile(file, 'utf8'))
        .replace("'{{title}}'", "'Autospec shared templates'")
        .replace("'{{name}}'", 'autospec')
        .replace('status: in progress', 'status: completed')
        .replace("'{{git-branch-or-none}}'", 'feature/diff-385')
        .replace("'{{tracker-key-or-none}}'", 'DIFF-385')
        .replace("'{{full-pr-or-mr-url-or-none}}'", 'https://github.com/difflab-io/difflab/pull/34')
        .replace('{{name}}', 'autospec')
      await writeFile(file, filled, 'utf8')

      // Act
      const doc = FlowArtifact.parse({
        slug: '261215-autospec',
        flowMd: await readFile(file, 'utf8'),
      })

      // Assert
      expect(doc.frontmatter?.flow).toBe('autospec')
      expect(doc.frontmatter?.status).toBe('completed')
      expect(doc.data.branchName).toBe('feature/diff-385')
      expect(doc.data.externalPrRef).toBe('https://github.com/difflab-io/difflab/pull/34')
      expect(doc.isRunning()).toBe(false)
    })

    it('when spec-driven-plan is filled, then PlanArtifact round-trips frontmatter and task counts', async () => {
      // Arrange
      const file = await service.scaffoldFromTemplate(
        'spec-driven-plan',
        cwd,
        'plans/261219-yaml-frontmatter',
        'PLAN.md',
      )
      const filled = (await readFile(file, 'utf8'))
        .replace("'{{title}}'", "'Move artifact metadata into YAML frontmatter'")
        .replace('status: draft', 'status: in progress')
        .replace("'{{branch}}'", 'feature/diff-386')
        .replace("'{{issue-or-none}}'", 'DIFF-386')
        .replace('- [ ] [Task A]', '- [x] Update templates')
      await writeFile(file, filled, 'utf8')

      // Act
      const doc = PlanArtifact.parse({
        slug: '261219-yaml-frontmatter',
        planMd: await readFile(file, 'utf8'),
      })

      // Assert
      expect(doc.frontmatter).toEqual({
        title: 'Move artifact metadata into YAML frontmatter',
        status: 'in progress',
        branch: 'feature/diff-386',
        issue: 'DIFF-386',
      })
      expect(doc.data.tasksTotal).toBe(1)
      expect(doc.data.tasksCompleted).toBe(1)
    })
  })

  describe('given populated review, diagnostic, and imported templates', () => {
    it('when code-review, blame-report, root-cause, and imported-artifact are filled, then each parser round-trips validated frontmatter', async () => {
      // Arrange
      const reviewFile = await service.scaffoldFromTemplate(
        'code-review',
        cwd,
        'reviews/261219-yaml-frontmatter',
        'REVIEW.md',
      )
      await writeFile(
        reviewFile,
        (await readFile(reviewFile, 'utf8'))
          .replace("'{{title}}'", "'PR #36 YAML frontmatter'")
          .replace("'{{commit-or-diff}}'", 'abc1234')
          .replace("'{{stated-objective-and-source}}'", 'DIFF-386 frontmatter migration')
          .replace("'{{actual-model-identity}}'", 'Claude Opus')
          .replace("'{{normal | adversarial}}'", 'normal'),
        'utf8',
      )

      const blameFile = await service.scaffoldFromTemplate(
        'blame-report',
        cwd,
        'blames/261215-regression',
        'BLAME.md',
      )
      await writeFile(
        blameFile,
        (await readFile(blameFile, 'utf8'))
          .replace("'{{title}}'", "'Parser bug in backfill'")
          .replace('status: in progress', 'status: completed')
          .replace("'{{high | medium | low}}'", 'medium')
          .replace("'{{commit-sha-or-none}}'", '1234abcd'),
        'utf8',
      )

      const rootCauseFile = await service.scaffoldFromTemplate(
        'root-cause',
        cwd,
        'rootcauses/261215-regression',
        'ROOTCAUSE.md',
      )
      await writeFile(
        rootCauseFile,
        (await readFile(rootCauseFile, 'utf8'))
          .replace("'{{title}}'", "'Duplicate regex parser drift'")
          .replace("'{{in progress | completed | blocked}}'", 'completed')
          .replace("'{{minimal-fix | escalate-to-autospec}}'", 'minimal-fix'),
        'utf8',
      )

      const importedFile = await service.scaffoldFromTemplate(
        'imported-artifact',
        cwd,
        'plans/261215-legacy',
        'PLAN.md',
      )
      await writeFile(
        importedFile,
        (await readFile(importedFile, 'utf8'))
          .replace("'{{title}}'", "'Legacy Plan Title'")
          .replace("'{{short-source-slug}}'", 'diffpi'),
        'utf8',
      )

      // Act
      const reviewDoc = ReviewArtifact.parse({ reviewMd: await readFile(reviewFile, 'utf8') })
      const blameDoc = BlameArtifact.parse({ blameMd: await readFile(blameFile, 'utf8') })
      const rootCauseDoc = RootCauseArtifact.parse({
        rootCauseMd: await readFile(rootCauseFile, 'utf8'),
      })
      const importedDoc = ImportedArtifact.parse({
        markdown: await readFile(importedFile, 'utf8'),
      })

      // Assert
      expect(reviewDoc.frontmatter?.mode).toBe('normal')
      expect(blameDoc.frontmatter?.confidence).toBe('medium')
      expect(blameDoc.data.blamedCommit).toBe('1234abcd')
      expect(rootCauseDoc.frontmatter?.recommended_scope).toBe('minimal-fix')
      expect(importedDoc.data.importedFrom).toBe('diffpi')
    })
  })

  describe('given populated verification-report templates', () => {
    it('when scaffolded for change verification and regression testing, then VerificationArtifact round-trips both kinds cleanly', async () => {
      // Arrange
      const verifyFile = await service.scaffoldFromTemplate(
        'verification-report',
        cwd,
        'plans/261220-verify/evidence',
        'phase-1-evidence.md',
      )
      await writeFile(
        verifyFile,
        (await readFile(verifyFile, 'utf8'))
          .replace("'{{title}}'", "'Phase 1 template verification'")
          .replace("'{{pass | fail | blocked}}'", 'pass')
          .replace("'{{verification | regression}}'", 'verification')
          .replace("'{{phase-or-review-target}}'", 'phase-1')
          .replace("'{{commit-sha-or-working-tree}}'", '5137cb4')
          .replace("'{{actual-model-identity}}'", 'Gemini Neon')
          .replace(
            "'{{acceptance-criteria | e2e-suite | capability-inference | mixed}}'",
            'acceptance-criteria',
          ),
        'utf8',
      )

      const regressionFile = await service.scaffoldFromTemplate(
        'verification-report',
        cwd,
        'plans/261220-verify/evidence',
        'regression-testing.md',
      )
      await writeFile(
        regressionFile,
        (await readFile(regressionFile, 'utf8'))
          .replace("'{{title}}'", "'PR baseline regression'")
          .replace("'{{pass | fail | blocked}}'", 'pass')
          .replace("'{{verification | regression}}'", 'regression')
          .replace("'{{phase-or-review-target}}'", 'review')
          .replace("'{{commit-sha-or-working-tree}}'", '5137cb4')
          .replace("'{{actual-model-identity}}'", 'Gemini Neon')
          .replace("'{{acceptance-criteria | e2e-suite | capability-inference | mixed}}'", 'mixed'),
        'utf8',
      )

      // Act
      const verifyDoc = VerificationArtifact.parse({
        slug: 'phase-1-evidence',
        reportMd: await readFile(verifyFile, 'utf8'),
      })
      const regressionDoc = VerificationArtifact.parse({
        slug: 'regression-testing',
        reportMd: await readFile(regressionFile, 'utf8'),
      })

      // Assert
      expect(verifyDoc.isPassed()).toBe(true)
      expect(verifyDoc.isRegression()).toBe(false)
      expect(verifyDoc.data.scopeSource).toBe('acceptance-criteria')

      expect(regressionDoc.isPassed()).toBe(true)
      expect(regressionDoc.isRegression()).toBe(true)
      expect(regressionDoc.data.scopeSource).toBe('mixed')
    })
  })

  describe('given populated batch-plan and canonical or legacy HOOK.md documents', () => {
    it('when scaffolded and filled, then BatchArtifact and HookArtifact round-trip cleanly and legacy setup hooks stay readable', async () => {
      // Arrange
      const batchFile = await service.scaffoldFromTemplate(
        'batch-plan',
        cwd,
        'batches/261221-tui-arcade',
        'BATCH.md',
      )
      await writeFile(
        batchFile,
        (await readFile(batchFile, 'utf8'))
          .replaceAll("'{{title}}'", "'TUI Arcade Batch'")
          .replaceAll('{{title}}', 'TUI Arcade Batch')
          .replaceAll("'{{plan | review | refactor | merge}}'", 'plan')
          .replaceAll("'{{base-branch}}'", 'main')
          .replaceAll("'{{plan-branch}}'", 'docs/tui-arcade-plan')
          .replaceAll('`{{plan-branch}}`', '`docs/tui-arcade-plan`')
          .replaceAll("'{{artifacts-dir}}'", 'docs/architecture/tui-arcade')
          .replaceAll("'{{tracker-project-or-none}}'", 'P-DIFF-93')
          .replaceAll('`{{plan-item-id}}`', '`plan-and-docs`')
          .replaceAll('`{{item-id}}`', '`tui-shell`')
          .replaceAll('`{{next-item-id}}`', '`game-snake`')
          .replace('[Strategic plan, ADRs, and architecture docs]', 'TUI Arcade architecture & ADR')
          .replace('[Item title]', 'Build unified TUI shell')
          .replace('[Item title]', 'Implement Snake game'),
        'utf8',
      )

      const hookFile = await service.scaffoldFromTemplate(
        'hook-definition',
        cwd,
        'hooks/on-batch-create',
        'HOOK.md',
      )
      await writeFile(
        hookFile,
        (await readFile(hookFile, 'utf8'))
          .replaceAll("'{{name}}'", 'on-batch-create')
          .replaceAll('{{name}}', 'on-batch-create')
          .replaceAll("'{{preference | event}}'", 'preference')
          .replaceAll("'{{handler}}'", 'default')
          .replaceAll('`{{handler}}`', '`default`')
          .replaceAll('`{{requires}}`', '`local`')
          .replaceAll('`{{receives}}`', '`workspace_key, batch_slug`')
          .replaceAll('`{{returns}}`', '`artifacts_dir, tracker_project`')
          .replace('{{trigger}}', 'Invoked during batch new.')
          .replace('{{instructions}}', 'Store docs under .difflab/batches/ and skip tracker sync.'),
        'utf8',
      )

      const legacyHookMd = [
        '# Hook: on-request-worktree',
        '',
        '- **Mux:** `herdr`',
        '- **Agent:** `agy`',
        '- **Session:** `difflab-flows`',
        '',
        '## Instructions',
        '',
        '- Create the worktree in Herdr.',
      ].join('\n')

      const syncHookMd = [
        '# on-batch-sync',
        '',
        '## Action',
        '',
        '- Handler: `herdr+agy`',
        '- Receives: `batch_slug, direction, item_id, summary`',
        '- Returns: `notified_targets, sync_actions, channel_kind`',
      ].join('\n')

      // Act
      const batchDoc = BatchArtifact.parse({
        slug: '261221-tui-arcade',
        batchMd: await readFile(batchFile, 'utf8'),
      })
      const canonicalHook = HookArtifact.parse({
        slug: 'on-batch-create',
        hookMd: await readFile(hookFile, 'utf8'),
      })
      const legacyHook = HookArtifact.parse({
        slug: 'on-request-worktree',
        hookMd: legacyHookMd,
      })
      const syncHook = HookArtifact.parse({
        slug: 'on-batch-sync',
        hookMd: syncHookMd,
      })

      // Assert
      expect(batchDoc.data.mode).toBe('plan')
      expect(batchDoc.data.branch).toBe('docs/tui-arcade-plan')
      expect(batchDoc.data.trackerProject).toBe('P-DIFF-93')
      expect(batchDoc.data.itemsTotal).toBe(3)
      expect(batchDoc.data.items[0]?.wave).toBe(0)
      expect(batchDoc.data.readyItemIds).toEqual(['plan-and-docs'])
      expect(batchDoc.downstreamItems('plan-and-docs').map((item) => item.id)).toEqual([
        'tui-shell',
        'game-snake',
      ])
      expect(batchDoc.hasCycle()).toBe(false)

      expect(canonicalHook.isCanonical()).toBe(true)
      expect(canonicalHook.isPreference()).toBe(true)
      expect(canonicalHook.data.receives).toEqual(['workspace_key', 'batch_slug'])
      expect(canonicalHook.data.returns).toEqual(['artifacts_dir', 'tracker_project'])

      expect(legacyHook.isCanonical()).toBe(false)
      expect(legacyHook.data.name).toBe('on-request-worktree')
      expect(legacyHook.data.category).toBe('preference')
      expect(legacyHook.data.handler).toBe('herdr+agy')

      expect(syncHook.isPreference()).toBe(true)
      expect(syncHook.data.name).toBe('on-batch-sync')
      expect(syncHook.data.category).toBe('preference')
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
