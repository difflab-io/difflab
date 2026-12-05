import { lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { createGitRepository, createGitWorktree } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('migrations', 'cutover', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given an existing developer upgrading across two worktrees', () => {
  it('when running routine read-only CLI commands in worktree A, then untracked state upgrades silently, worktree B stays readable, and Git manifests stay untouched', async () => {
    // Arrange
    const ctx = await openContext('cutover--two-worktree-seamless-upgrade')
    const mainRepo = await createGitRepository(ctx.workspaceDir, {
      subpath: 'main-repo',
      originUrl: 'https://github.com/acme/cutover-repo.git',
    })
    const siblingWorktree = createGitWorktree(
      mainRepo,
      join(ctx.workspaceDir, 'sibling-worktree'),
      'feature/sibling',
    )
    await ctx.runCli([
      'project',
      'add',
      'CUT',
      '--name',
      'Cutover Workspace',
      '--repo',
      'https://github.com/acme/cutover-repo.git',
    ])
    const legacyStore = join(ctx.difflabHome, 'projects', 'CUT', 'github.com--acme--cutover-repo')
    await mkdir(join(legacyStore, 'plans', '261102-active'), { recursive: true })
    await writeFile(join(legacyStore, 'plans', '261102-active', 'PLAN.md'), '# Active Plan\n')
    for (const dir of [mainRepo, siblingWorktree]) {
      await symlink(legacyStore, join(dir, '.difflab'))
      await writeFile(join(dir, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: CUT\n')
    }

    // Act: routine read-only CLI invocation in mainRepo triggers automatic in-process global store migration
    const listResult = await ctx.runCli(['workspace', 'list'], { cwd: mainRepo })

    // Assert: global store moved with compat symlink, both worktrees resolve plans, v1 manifests untouched
    expect(listResult.exitCode).toBe(0)
    expect(listResult.stdout).toContain('CUT\tCutover Workspace')
    expect((await lstat(join(ctx.difflabHome, 'projects'))).isSymbolicLink()).toBe(true)
    expect(
      await readFile(join(mainRepo, '.difflab', 'plans', '261102-active', 'PLAN.md'), 'utf8'),
    ).toBe('# Active Plan\n')
    expect(
      await readFile(
        join(siblingWorktree, '.difflab', 'plans', '261102-active', 'PLAN.md'),
        'utf8',
      ),
    ).toBe('# Active Plan\n')
    expect(await readFile(join(mainRepo, 'difflab.yaml'), 'utf8')).toContain('schemaVersion: 1')
    expect(await readFile(join(siblingWorktree, 'difflab.yaml'), 'utf8')).toContain(
      'schemaVersion: 1',
    )
  })
})

describe('given a local-only developer cutting over to a signed-in remote organization', () => {
  it('when promoting local workspaces and switching to remote org mode, then the same checkout works with zero repo edits, isolates across orgs, and can fall back offline', async () => {
    // Arrange
    const ctx = await openContext('cutover--local-to-remote-org-and-back-offline')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/acme/bridge-repo.git',
    })
    await ctx.runCli([
      'project',
      'add',
      'CORE',
      '--name',
      'Core Local',
      '--repo',
      'https://github.com/acme/bridge-repo.git',
    ])
    await ctx.runCli(['init', 'CORE'], { cwd: repoDir })
    await ctx.runCli(
      ['templates', 'scaffold', 'spec-driven-plan', '.difflab/plans/261204-bridge', 'PLAN.md'],
      { cwd: repoDir },
    )
    const manifestBefore = await readFile(join(repoDir, 'difflab.yaml'), 'utf8')

    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const cloudApi = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: 'e2e-cutover-token',
      },
    })
    const orgAEnv = {
      DIFFLAB_MODE: undefined,
      DIFFLAB_API_URL: cloudApi.apiUrl,
      DIFFLAB_API_TOKEN: 'e2e-cutover-token',
      DIFFLAB_ORG: 'org-a',
    }
    const orgBEnv = { ...orgAEnv, DIFFLAB_ORG: 'org-b' }

    // Act: promote local workspaces to org-a, switch env to org-a, check org-b isolation, then fall back to local
    const pushResult = await ctx.runCli(['migrate', '--push'], { env: orgAEnv })
    const orgAList = await ctx.runCli(['workspace', 'list'], { cwd: repoDir, env: orgAEnv })
    const orgBList = await ctx.runCli(['workspace', 'list'], { cwd: repoDir, env: orgBEnv })
    const offlineList = await ctx.runCli(['workspace', 'list'], { cwd: repoDir })

    // Assert
    expect(pushResult.exitCode).toBe(0)
    expect(orgAList.exitCode).toBe(0)
    expect(orgAList.stdout).toContain('CORE\tCore Local')
    expect(orgBList.stdout.trim()).toBe('No workspaces yet.')
    expect(offlineList.stdout).toContain('CORE\tCore Local')
    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toBe(manifestBefore)
    expect(
      await readFile(join(repoDir, '.difflab', 'plans', '261204-bridge', 'PLAN.md'), 'utf8'),
    ).toContain('## Intent')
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
