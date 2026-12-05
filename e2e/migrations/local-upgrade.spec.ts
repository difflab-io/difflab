import { execFileSync } from 'node:child_process'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'
import { createRecordedAgyMock } from './helpers/agy-mock.js'
import { connectMigrationMcp, type MigrationMcpClient } from './helpers/mcp-client.js'
import { installOldDifflabCli } from './helpers/old-cli.js'
import { snapshotMigrationState, writeMigrationSummary } from './helpers/snapshot.js'

// Setup -----------------------------------------------------------------------
const LEGACY_CLI_VERSION = '0.17.0'
let activeCtx: E2ETestContext | null = null
let activeMcp: MigrationMcpClient | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('migrations', 'local-upgrade', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given a local-only user upgrading from published difflab CLI v0.17.0', () => {
  it('when creating projects and running plan, review, and flow MCP ops on v0.17.0, migrating, and repeating them on the current CLI, then SQLite DB tables and root/repo artifacts upgrade cleanly', async () => {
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

    // Act (Phase 1 — Before migration on published difflab@0.17.0 CLI + stdio MCP)
    const oldVersion = await runOldCli(['--version'])
    expect(oldVersion.exitCode).toBe(0)
    expect(oldVersion.stdout.trim()).toBe(LEGACY_CLI_VERSION)

    expect(
      (
        await runOldCli([
          'project',
          'add',
          'HELLO',
          '--name',
          'Hello Difflab',
          '--repo',
          'https://github.com/acme/hello-difflab.git',
        ])
      ).exitCode,
    ).toBe(0)
    expect(
      (
        await runOldCli([
          'project',
          'add',
          'DOCS',
          '--name',
          'Difflab Docs',
          '--repo',
          'https://github.com/acme/difflab-docs.git',
        ])
      ).exitCode,
    ).toBe(0)
    expect((await runOldCli(['init', 'HELLO'])).exitCode).toBe(0)

    // Exercise the real v0.17.0 MCP server (same tools invoked by difflab-plan, difflab-review, difflab-flow)
    const oldMcp = await connectMigrationMcp(ctx, {
      entrypoint: oldCliEntrypoint,
      label: `difflab@${LEGACY_CLI_VERSION}`,
    })
    activeMcp = oldMcp
    const oldContext = await oldMcp.callTool('project_context', { cwd: repoDir })
    expect(oldContext.isError).toBe(false)
    expect(oldContext.text).toContain('HELLO')

    const oldPlanScaffold = await oldMcp.callTool('scaffold', {
      name: 'spec-driven-plan',
      path: '.difflab/plans/261204-hello-difflab',
      filename: 'PLAN.md',
      cwd: repoDir,
    })
    const oldReviewScaffold = await oldMcp.callTool('scaffold', {
      name: 'code-review',
      path: '.difflab/reviews/261204-hello-review',
      filename: 'REVIEW.md',
      cwd: repoDir,
    })
    const oldFlowScaffold = await oldMcp.callTool('scaffold', {
      name: 'flow-instance',
      path: '.difflab/flows/261204-hello-flow',
      filename: 'FLOW.md',
      cwd: repoDir,
    })
    expect(oldPlanScaffold.isError).toBe(false)
    expect(oldReviewScaffold.isError).toBe(false)
    expect(oldFlowScaffold.isError).toBe(false)

    const preAgy = await agy.runRecording('hello-difflab-pre-migration', repoDir)
    expect(preAgy.exitCode).toBe(0)

    // Append real timestamped progress logs via v0.17.0 MCP log_append
    const oldPlanLog = await oldMcp.callTool('log_append', {
      path: join(
        ctx.difflabHome,
        'projects',
        'HELLO',
        'github.com--acme--hello-difflab',
        'plans',
        '261204-hello-difflab',
        'logs.txt',
      ),
      message: 'Completed hello-difflab plan via difflab@0.17.0 MCP',
    })
    const oldFlowLog = await oldMcp.callTool('log_append', {
      path: join(
        ctx.difflabHome,
        'projects',
        'HELLO',
        'github.com--acme--hello-difflab',
        'flows',
        '261204-hello-flow',
        'logs.txt',
      ),
      message: 'Completed hello-difflab flow via difflab@0.17.0 MCP',
    })
    expect(oldPlanLog.isError).toBe(false)
    expect(oldFlowLog.isError).toBe(false)
    await oldMcp.close()
    activeMcp = null

    expect(runBunScript(join(repoDir, 'src', 'hello.js'), repoDir)).toBe('hello difflab')

    // Capture inspectable BEFORE snapshot (local.sqlite db-dump.json, root difflab-home/, project repo/)
    const beforeSnapshot = await snapshotMigrationState('before', {
      rootDir: ctx.rootDir,
      difflabHome: ctx.difflabHome,
      repoDir,
    })

    // Assert pre-migration DB and disk state
    expect(Object.keys(beforeSnapshot.dbDump)).toContain('projects')
    expect(Object.keys(beforeSnapshot.dbDump)).not.toContain('workspaces')
    expect(beforeSnapshot.dbDump.projects?.map((row) => row.key).sort()).toEqual(['DOCS', 'HELLO'])
    expect(beforeSnapshot.dbDump.git_remotes).toHaveLength(2)
    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toContain('schemaVersion: 1')
    expect(await readlink(join(repoDir, '.difflab'))).toContain(join('projects', 'HELLO'))
    expect((await lstat(join(ctx.difflabHome, 'projects'))).isDirectory()).toBe(true)

    // Act (Phase 2 — Upgrade via current CLI `difflab migrate`)
    const checkBefore = await ctx.runCli(['migrate', '--check'], { cwd: repoDir })
    const migrateRun = await ctx.runCli(['migrate'], { cwd: repoDir })
    const checkAfter = await ctx.runCli(['migrate', '--check'], { cwd: repoDir })

    expect(checkBefore.exitCode).toBe(0)
    expect(checkBefore.stdout).toContain('Pending Difflab taxonomy migrations:')
    expect(checkBefore.stdout).toContain('schemaVersion 1')
    expect(migrateRun.exitCode).toBe(0)
    expect(checkAfter.exitCode).toBe(0)
    expect(checkAfter.stdout).toContain('No pending Difflab taxonomy migrations detected.')

    // Act (Phase 3 — Repeat the same CLI + MCP plan/review/flow ops on the current CLI)
    const listWorkspaces = await ctx.runCli(['workspace', 'list'], { cwd: repoDir })
    const listLegacyAlias = await ctx.runCli(['project', 'list'], { cwd: repoDir })

    const newMcp = await connectMigrationMcp(ctx, { label: 'difflab@current' })
    activeMcp = newMcp
    const newTools = await newMcp.listTools()
    expect(newTools).toContain('workspace_context')
    expect(newTools).toContain('project_context')

    const newContext = await newMcp.callTool('workspace_context', { cwd: repoDir })
    const compatContext = await newMcp.callTool('project_context', { cwd: repoDir })
    expect(newContext.isError).toBe(false)
    expect(compatContext.isError).toBe(false)
    expect(newContext.text).toContain('HELLO')

    const newPlanScaffold = await newMcp.callTool('scaffold', {
      name: 'spec-driven-plan',
      path: '.difflab/plans/261204-hello-workspace',
      filename: 'PLAN.md',
      cwd: repoDir,
    })
    const newReviewScaffold = await newMcp.callTool('scaffold', {
      name: 'code-review',
      path: '.difflab/reviews/261204-hello-workspace-review',
      filename: 'REVIEW.md',
      cwd: repoDir,
    })
    const newFlowScaffold = await newMcp.callTool('scaffold', {
      name: 'flow-instance',
      path: '.difflab/flows/261204-hello-workspace-flow',
      filename: 'FLOW.md',
      cwd: repoDir,
    })
    expect(newPlanScaffold.isError).toBe(false)
    expect(newReviewScaffold.isError).toBe(false)
    expect(newFlowScaffold.isError).toBe(false)

    const postAgy = await agy.runRecording('hello-difflab-post-migration', repoDir)
    expect(postAgy.exitCode).toBe(0)

    const newPlanLog = await newMcp.callTool('log_append', {
      path: join(
        ctx.difflabHome,
        'workspaces',
        'HELLO',
        'github.com--acme--hello-difflab',
        'plans',
        '261204-hello-workspace',
        'logs.txt',
      ),
      message: 'Completed hello-workspace plan via current difflab MCP',
    })
    const newFlowLog = await newMcp.callTool('log_append', {
      path: join(
        ctx.difflabHome,
        'workspaces',
        'HELLO',
        'github.com--acme--hello-difflab',
        'flows',
        '261204-hello-workspace-flow',
        'logs.txt',
      ),
      message: 'Completed hello-workspace flow via current difflab MCP',
    })
    expect(newPlanLog.isError).toBe(false)
    expect(newFlowLog.isError).toBe(false)
    await newMcp.close()
    activeMcp = null

    expect(runBunScript(join(repoDir, 'src', 'hello-workspace.js'), repoDir)).toBe(
      'hello difflab from workspace',
    )

    // Capture inspectable AFTER snapshot (local.sqlite db-dump.json, root difflab-home/, project repo/) + summary.md
    const afterSnapshot = await snapshotMigrationState('after', {
      rootDir: ctx.rootDir,
      difflabHome: ctx.difflabHome,
      repoDir,
    })
    const summaryPath = await writeMigrationSummary(ctx.rootDir, beforeSnapshot, afterSnapshot)

    // Assert post-migration DB tables, preserved legacy artifacts, and repeated MCP ops
    expect(Object.keys(afterSnapshot.dbDump)).toContain('workspaces')
    expect(Object.keys(afterSnapshot.dbDump)).not.toContain('projects')
    expect(afterSnapshot.dbDump.workspaces?.map((row) => row.key).sort()).toEqual(['DOCS', 'HELLO'])
    expect(afterSnapshot.dbDump.git_remotes).toHaveLength(2)
    expect(afterSnapshot.dbDump.kysely_migration?.map((row) => row.name)).toContain(
      '0004_projects_to_workspaces',
    )

    expect(listWorkspaces.exitCode).toBe(0)
    expect(listWorkspaces.stdout).toContain('HELLO\tHello Difflab')
    expect(listWorkspaces.stdout).toContain('DOCS\tDifflab Docs')
    expect(listLegacyAlias.exitCode).toBe(0)
    expect(listLegacyAlias.stdout).toContain('HELLO\tHello Difflab')

    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toContain('schemaVersion: 2')
    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toContain('workspace:')
    expect(await readlink(join(repoDir, '.difflab'))).toContain(join('workspaces', 'HELLO'))
    expect((await lstat(join(ctx.difflabHome, 'projects'))).isSymbolicLink()).toBe(true)
    expect((await lstat(join(ctx.difflabHome, 'workspaces'))).isDirectory()).toBe(true)

    // Pre-migration and post-migration plans, reviews, flows, and logs are all readable through .difflab/
    expect(
      await readFile(join(repoDir, '.difflab', 'plans', '261204-hello-difflab', 'PLAN.md'), 'utf8'),
    ).toContain('Hello Difflab (pre-migration)')
    expect(
      await readFile(
        join(repoDir, '.difflab', 'plans', '261204-hello-difflab', 'logs.txt'),
        'utf8',
      ),
    ).toContain('difflab@0.17.0 MCP')
    expect(
      await readFile(
        join(repoDir, '.difflab', 'reviews', '261204-hello-review', 'REVIEW.md'),
        'utf8',
      ),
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
        join(repoDir, '.difflab', 'plans', '261204-hello-workspace', 'logs.txt'),
        'utf8',
      ),
    ).toContain('current difflab MCP')
    expect(
      await readFile(
        join(repoDir, '.difflab', 'reviews', '261204-hello-workspace-review', 'REVIEW.md'),
        'utf8',
      ),
    ).toContain('Hello Difflab Workspace (post-migration)')

    // Retained before/after snapshots, SQLite dumps, and summary exist for human inspection
    const summary = await readFile(summaryPath, 'utf8')
    expect(summary).toContain('Before Migration')
    expect(summary).toContain('After Migration')
    expect(summary).toContain('0004_projects_to_workspaces')
    expect(summary).toContain('projects -> workspaces')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (activeMcp) {
    const currentMcp = activeMcp
    activeMcp = null
    try {
      await currentMcp.close()
    } catch {
      // Best-effort close.
    }
  }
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
