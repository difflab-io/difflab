import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { TemplateService } from 'difflab-templates/service'
import { createTempDirectory } from 'utils/testx'
import {
  backfillLocalFlowRuns,
  deterministicBackfillFlowRunId,
  DifflabDb,
  LOCAL_ORGANIZATION_ID,
  type DatabaseConfig,
} from '../index.js'

// Setup -----------------------------------------------------------------------
let tempDir: Awaited<ReturnType<typeof createTempDirectory>>
let db: DifflabDb
let homeDir: string
let workspacesDir: string
let templateService: TemplateService

beforeEach(async () => {
  tempDir = await createTempDirectory('difflab-backfill-frontmatter-')
  homeDir = join(tempDir.path, 'home')
  workspacesDir = join(homeDir, 'workspaces')
  await mkdir(workspacesDir, { recursive: true })

  const sqliteConfig: DatabaseConfig = {
    dialect: 'sqlite',
    path: join(homeDir, 'local.sqlite'),
  }
  await DifflabDb.migrate(sqliteConfig)
  db = await DifflabDb.fromConfig(sqliteConfig)
  templateService = new TemplateService({ home: homeDir })
})

// Tests -----------------------------------------------------------------------
describe('backfillLocalFlowRuns frontmatter parity', () => {
  describe('given scaffolded frontmatter FLOW.md and equivalent legacy Markdown-body FLOW.md', () => {
    it('when backfilled into local SQLite, then native frontmatter and legacy runs persist identical flow metadata', async () => {
      // Arrange
      const repoDir = join(workspacesDir, 'MAIN', 'github.com--difflab-io--difflab')
      await mkdir(repoDir, { recursive: true })

      const fmFlowPath = await templateService.scaffoldFromTemplate(
        'flow-instance',
        repoDir,
        'flows/261219-autospec-fm',
        'FLOW.md',
      )
      const filledFm = (await readFile(fmFlowPath, 'utf8'))
        .replace("'{{title}}'", "'Flow run: autospec'")
        .replace("'{{name}}'", 'autospec')
        .replace('{{name}}', 'autospec')
        .replace('status: in progress', 'status: completed')
        .replace("'{{definition-sha256}}'", 'eb88e37563a628773a7d701c4f71249e')
        .replace("'{{run-id}}'", '261219-autospec-fm')
        .replace("'{{git-branch-or-none}}'", 'feature/diff-386')
        .replace("'{{tracker-key-or-none}}'", 'DIFF-386')
        .replace("'{{full-pr-or-mr-url-or-none}}'", 'https://github.com/difflab-io/difflab/pull/36')
        .replace(
          '- [ ] 1. {{selected-step-id}} — {{resolved-handler}}',
          '- [x] 1. implement — plan go',
        )
      await writeFile(fmFlowPath, filledFm, 'utf8')
      const logsTxt = [
        '[261219 10:00:00]: Step 1 started: implement',
        '[261219 10:12:00]: Step 1 complete: implement',
      ].join('\n')
      await writeFile(join(repoDir, 'flows', '261219-autospec-fm', 'logs.txt'), logsTxt, 'utf8')

      const legacyDir = join(repoDir, 'flows', '261219-autospec-legacy')
      await mkdir(legacyDir, { recursive: true })
      await writeFile(
        join(legacyDir, 'FLOW.md'),
        [
          '# Flow run: autospec',
          '',
          '- **Status:** completed',
          '- **Definition SHA-256:** eb88e37563a628773a7d701c4f71249e',
          '- **Branch:** feature/diff-386',
          '- **Issue:** DIFF-386',
          '- **PR:** https://github.com/difflab-io/difflab/pull/36',
          '',
          '## Steps',
          '',
          '- [x] 1. implement — plan go',
        ].join('\n'),
        'utf8',
      )
      await writeFile(join(legacyDir, 'logs.txt'), logsTxt, 'utf8')

      // Act
      const summary = await backfillLocalFlowRuns(db, workspacesDir)
      const fmId = deterministicBackfillFlowRunId(
        'MAIN',
        'github.com--difflab-io--difflab',
        '261219-autospec-fm',
      )
      const legacyId = deterministicBackfillFlowRunId(
        'MAIN',
        'github.com--difflab-io--difflab',
        '261219-autospec-legacy',
      )
      const fmRow = await db.metrics.getFlowRunById(LOCAL_ORGANIZATION_ID, fmId)
      const legacyRow = await db.metrics.getFlowRunById(LOCAL_ORGANIZATION_ID, legacyId)

      // Assert
      expect(summary).toEqual({ scanned: 2, inserted: 2, skipped: 0 })
      expect(fmRow).not.toBeNull()
      expect(legacyRow).not.toBeNull()
      expect({
        flowName: fmRow!.flowName,
        flowRev: fmRow!.flowRev,
        status: fmRow!.status,
        branchName: fmRow!.branchName,
        externalPrRef: fmRow!.externalPrRef,
        externalIssueRef: fmRow!.externalIssueRef,
        durationMs: fmRow!.durationMs,
        startedAt: fmRow!.startedAt,
        endedAt: fmRow!.endedAt,
      }).toEqual({
        flowName: legacyRow!.flowName,
        flowRev: legacyRow!.flowRev,
        status: legacyRow!.status,
        branchName: legacyRow!.branchName,
        externalPrRef: legacyRow!.externalPrRef,
        externalIssueRef: legacyRow!.externalIssueRef,
        durationMs: legacyRow!.durationMs,
        startedAt: legacyRow!.startedAt,
        endedAt: legacyRow!.endedAt,
      })
    })

    it('when an imported-flow template is scaffolded with YAML frontmatter and backfilled, then provenance metadata is recorded', async () => {
      // Arrange
      const repoDir = join(workspacesDir, 'MAIN', 'github.com--difflab-io--difflab')
      await mkdir(repoDir, { recursive: true })
      const importedPath = await templateService.scaffoldFromTemplate(
        'imported-flow',
        repoDir,
        'flows/261001-autofix-diff-210',
        'FLOW.md',
      )
      const filledImported = (await readFile(importedPath, 'utf8'))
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
          '  - synthesized timestamps\n  - missing token log',
        )
      await writeFile(importedPath, filledImported, 'utf8')

      // Act
      const summary = await backfillLocalFlowRuns(db, workspacesDir)
      const runId = deterministicBackfillFlowRunId(
        'MAIN',
        'github.com--difflab-io--difflab',
        '261001-autofix-diff-210',
      )
      const row = await db.metrics.getFlowRunById(LOCAL_ORGANIZATION_ID, runId)
      const metrics = row?.metricsJson
        ? (JSON.parse(row.metricsJson) as Record<string, unknown>)
        : null

      // Assert
      expect(summary).toEqual({ scanned: 1, inserted: 1, skipped: 0 })
      expect(row).toMatchObject({
        flowName: 'autofix',
        status: 'succeeded',
        branchName: 'fix/diff-210',
        externalPrRef: 'https://github.com/difflab-io/difflab/pull/19',
        externalIssueRef: 'DIFF-210',
        durationMs: 1_500_000,
      })
      expect(metrics).toMatchObject({
        imported: true,
        importedFrom: 'codevoyant',
        legacySourcePath: '~/.codevoyant/flows/261001-autofix.md',
        compatibilityNotes: ['synthesized timestamps', 'missing token log'],
      })
    })

    it('when a flow directory has logs.jsonl alongside legacy logs.txt, then logs.jsonl UTC timestamps take precedence', async () => {
      // Arrange
      const repoDir = join(workspacesDir, 'MAIN', 'github.com--difflab-io--difflab')
      const flowDir = join(repoDir, 'flows', '261228-autospec-jsonl')
      await mkdir(flowDir, { recursive: true })
      await writeFile(
        join(flowDir, 'FLOW.md'),
        [
          '---',
          "title: 'Flow run: autospec'",
          'flow: autospec',
          'status: completed',
          '---',
          '',
          '## Steps',
          '',
          '- [x] 1. implement — plan go',
        ].join('\n'),
        'utf8',
      )
      await writeFile(
        join(flowDir, 'logs.txt'),
        ['[261228 10:00:00]: Legacy start', '[261228 10:01:00]: Legacy end'].join('\n'),
        'utf8',
      )
      await writeFile(
        join(flowDir, 'logs.jsonl'),
        [
          JSON.stringify({
            ts: '2026-12-28T19:00:00.000Z',
            msg: 'Step 1 started',
            level: 'info',
            phase: 'phase-1',
          }),
          JSON.stringify({
            ts: '2026-12-28T19:15:00.000Z',
            msg: 'Step 1 complete',
            level: 'info',
            phase: 'phase-1',
          }),
        ].join('\n'),
        'utf8',
      )

      // Act
      const summary = await backfillLocalFlowRuns(db, workspacesDir)
      const runId = deterministicBackfillFlowRunId(
        'MAIN',
        'github.com--difflab-io--difflab',
        '261228-autospec-jsonl',
      )
      const row = await db.metrics.getFlowRunById(LOCAL_ORGANIZATION_ID, runId)

      // Assert
      expect(summary).toEqual({ scanned: 1, inserted: 1, skipped: 0 })
      expect(row?.startedAt).toBe('2026-12-28T19:00:00.000Z')
      expect(row?.endedAt).toBe('2026-12-28T19:15:00.000Z')
      expect(row?.durationMs).toBe(900_000)
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await db.close()
  await tempDir.cleanup()
})
