import { execFileSync } from 'node:child_process'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'
import { createRecordedAgyMock } from './helpers/agy-mock.js'
import { installOldDifflabCli } from './helpers/old-cli.js'
import { snapshotMigrationState, writeMigrationSummary } from './helpers/snapshot.js'

// Setup -----------------------------------------------------------------------
const LEGACY_CLI_VERSION = '0.17.0'
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('migrations', 'local-upgrade', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given a local-only user upgrading from published difflab CLI v0.17.0', () => {
  it('when creating projects, plans, and flows on v0.17.0, migrating, and repeating the same ops on the current CLI, then before and after root and repo artifacts are preserved cleanly', async () => {
    // Arrange: install real published v0.17.0 CLI, create git repo, and install recorded agy mock
    const ctx = await openContext('v0-17-0-to-current--hello-difflab')
    const oldCliEntrypoint = await installOldDifflabCli(LEGACY_CLI_VERSION)
    const agy = await createRecordedAgyMock(ctx)
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'hello-difflab',
      originUrl: 'https://github.com/acme/hello-difflab.git',
    })

    const runOldCli = (args: string[], cwd = repoDir) =>
      ctx.runCli(args, {
        cwd,
        entrypoint: oldCliEntrypoint,
        label: `difflab@${LEGACY_CLI_VERSION}`,
      })

    // Act (Phase 1 — Before migration on published difflab@0.17.0)
    const oldVersion = await runOldCli(['--version'])
    expect(oldVersion.exitCode).toBe(0)
    expect(oldVersion.stdout.trim()).toBe(LEGACY_CLI_VERSION)

    const addHello = await runOldCli([
      'project',
      'add',
      'HELLO',
      '--name',
      'Hello Difflab',
      '--repo',
      'https://github.com/acme/hello-difflab.git',
    ])
    expect(addHello.exitCode).toBe(0)

    const addDocs = await runOldCli([
      'project',
      'add',
      'DOCS',
      '--name',
      'Difflab Docs',
      '--repo',
      'https://github.com/acme/difflab-docs.git',
    ])
    expect(addDocs.exitCode).toBe(0)

    const initOld = await runOldCli(['init', 'HELLO'])
    expect(initOld.exitCode).toBe(0)

    const scaffoldOldPlan = await runOldCli([
      'templates',
      'scaffold',
      'spec-driven-plan',
      '.difflab/plans/261204-hello-difflab',
      'PLAN.md',
      '--cwd',
      repoDir,
    ])
    expect(scaffoldOldPlan.exitCode).toBe(0)

    const scaffoldOldFlow = await runOldCli([
      'templates',
      'scaffold',
      'flow-instance',
      '.difflab/flows/261204-hello-flow',
      'FLOW.md',
      '--cwd',
      repoDir,
    ])
    expect(scaffoldOldFlow.exitCode).toBe(0)

    const preAgy = await agy.runRecording('hello-difflab-pre-migration', repoDir)
    expect(preAgy.exitCode).toBe(0)

    const preProgramOutput = runBunScript(join(repoDir, 'src', 'hello.js'), repoDir)
    expect(preProgramOutput).toBe('hello difflab')

    // Capture inspectable BEFORE snapshot (root difflab-home/ and project-specific repo/)
    const beforeSnapshot = await snapshotMigrationState('before', {
      rootDir: ctx.rootDir,
      difflabHome: ctx.difflabHome,
      repoDir,
    })

    // Assert pre-migration state
    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toContain('schemaVersion: 1')
    expect(await readlink(join(repoDir, '.difflab'))).toContain(join('projects', 'HELLO'))
    expect((await lstat(join(ctx.difflabHome, 'projects'))).isDirectory()).toBe(true)

    // Act (Phase 2 — Upgrade via current CLI `difflab migrate`)
    const checkBefore = await ctx.runCli(['migrate', '--check'], { cwd: repoDir })
    const migrateRun = await ctx.runCli(['migrate'], { cwd: repoDir })
    const checkAfter = await ctx.runCli(['migrate', '--check'], { cwd: repoDir })

    // Assert migration outcome
    expect(checkBefore.exitCode).toBe(0)
    expect(checkBefore.stdout).toContain('Pending Difflab taxonomy migrations:')
    expect(checkBefore.stdout).toContain('schemaVersion 1')
    expect(migrateRun.exitCode).toBe(0)
    expect(checkAfter.exitCode).toBe(0)
    expect(checkAfter.stdout).toContain('No pending Difflab taxonomy migrations detected.')

    // Act (Phase 3 — Repeat the same operations on the current CLI after migration)
    const listWorkspaces = await ctx.runCli(['workspace', 'list'], { cwd: repoDir })
    const listLegacyAlias = await ctx.runCli(['project', 'list'], { cwd: repoDir })

    const scaffoldNewPlan = await ctx.runCli(
      [
        'templates',
        'scaffold',
        'spec-driven-plan',
        '.difflab/plans/261204-hello-workspace',
        'PLAN.md',
        '--cwd',
        repoDir,
      ],
      { cwd: repoDir },
    )
    const scaffoldNewFlow = await ctx.runCli(
      [
        'templates',
        'scaffold',
        'flow-instance',
        '.difflab/flows/261204-hello-workspace-flow',
        'FLOW.md',
        '--cwd',
        repoDir,
      ],
      { cwd: repoDir },
    )
    const postAgy = await agy.runRecording('hello-difflab-post-migration', repoDir)
    const postProgramOutput = runBunScript(join(repoDir, 'src', 'hello-workspace.js'), repoDir)

    // Capture inspectable AFTER snapshot (root difflab-home/ and project-specific repo/) + summary.md
    const afterSnapshot = await snapshotMigrationState('after', {
      rootDir: ctx.rootDir,
      difflabHome: ctx.difflabHome,
      repoDir,
    })
    const summaryPath = await writeMigrationSummary(ctx.rootDir, beforeSnapshot, afterSnapshot)

    // Assert post-migration state, preserved legacy artifacts, and repeated ops
    expect(listWorkspaces.exitCode).toBe(0)
    expect(listWorkspaces.stdout).toContain('HELLO\tHello Difflab')
    expect(listWorkspaces.stdout).toContain('DOCS\tDifflab Docs')
    expect(listLegacyAlias.exitCode).toBe(0)
    expect(listLegacyAlias.stdout).toContain('HELLO\tHello Difflab')

    expect(scaffoldNewPlan.exitCode).toBe(0)
    expect(scaffoldNewFlow.exitCode).toBe(0)
    expect(postAgy.exitCode).toBe(0)
    expect(postProgramOutput).toBe('hello difflab from workspace')

    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toContain('schemaVersion: 2')
    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toContain('workspace:')
    expect(await readlink(join(repoDir, '.difflab'))).toContain(join('workspaces', 'HELLO'))
    expect((await lstat(join(ctx.difflabHome, 'projects'))).isSymbolicLink()).toBe(true)
    expect((await lstat(join(ctx.difflabHome, 'workspaces'))).isDirectory()).toBe(true)

    // Pre-migration and post-migration plans/flows are both readable through .difflab/
    expect(
      await readFile(join(repoDir, '.difflab', 'plans', '261204-hello-difflab', 'PLAN.md'), 'utf8'),
    ).toContain('Hello Difflab (pre-migration)')
    expect(
      await readFile(join(repoDir, '.difflab', 'flows', '261204-hello-flow', 'FLOW.md'), 'utf8'),
    ).toContain('hello-difflab (pre-migration)')
    expect(
      await readFile(
        join(repoDir, '.difflab', 'plans', '261204-hello-workspace', 'PLAN.md'),
        'utf8',
      ),
    ).toContain('Hello Difflab Workspace (post-migration)')
    expect(
      await readFile(
        join(repoDir, '.difflab', 'flows', '261204-hello-workspace-flow', 'FLOW.md'),
        'utf8',
      ),
    ).toContain('hello-difflab-workspace (post-migration)')

    // Retained before/after snapshots and summary exist for human inspection
    const summary = await readFile(summaryPath, 'utf8')
    expect(summary).toContain('Before Migration')
    expect(summary).toContain('After Migration')
    expect(summary).toContain('projects -> workspaces')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (activeCtx) {
    const current = activeCtx
    activeCtx = null
    await current.cleanup()
  }
})

// Helpers ---------------------------------------------------------------------
function runBunScript(scriptPath: string, cwd: string): string {
  return execFileSync(process.execPath, [scriptPath], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
