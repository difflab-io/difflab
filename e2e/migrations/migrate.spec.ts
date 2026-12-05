import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('migrations', 'migrate', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given a legacy checkout with v1 manifest and legacy store', () => {
  it('when running difflab migrate --check, then pending upgrades are reported without modifying disk', async () => {
    // Arrange
    const ctx = await openContext('migrate--check-reports-without-mutating')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/acme/legacy-repo.git',
    })
    const legacyStore = join(ctx.difflabHome, 'projects', 'LEG', 'github.com--acme--legacy-repo')
    await mkdir(join(legacyStore, 'plans', '261101-demo'), { recursive: true })
    await writeFile(join(legacyStore, 'plans', '261101-demo', 'PLAN.md'), '# Existing Plan\n')
    await symlink(legacyStore, join(repoDir, '.difflab'))
    await writeFile(join(repoDir, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: LEG\n')

    // Act
    const result = await ctx.runCli(['migrate', '--check'], { cwd: repoDir })

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('Pending Difflab taxonomy migrations')
    expect(result.stdout).toContain('schemaVersion 1')
    expect(await readFile(join(repoDir, 'difflab.yaml'), 'utf8')).toContain('schemaVersion: 1')
  })

  it('when running difflab migrate, then difflab.yaml upgrades to v2 and existing plan files stay intact', async () => {
    // Arrange
    const ctx = await openContext('migrate--upgrades-manifest-and-preserves-plans')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/acme/legacy-repo.git',
    })
    const legacyStore = join(ctx.difflabHome, 'projects', 'LEG', 'github.com--acme--legacy-repo')
    await mkdir(join(legacyStore, 'plans', '261101-demo'), { recursive: true })
    await writeFile(join(legacyStore, 'plans', '261101-demo', 'PLAN.md'), '# Preserved Plan\n')
    await symlink(legacyStore, join(repoDir, '.difflab'))
    await writeFile(join(repoDir, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: LEG\n')

    // Act
    const result = await ctx.runCli(['migrate'], { cwd: repoDir })
    const recheck = await ctx.runCli(['migrate', '--check'], { cwd: repoDir })

    // Assert
    expect(result.exitCode).toBe(0)
    const manifest = await readFile(join(repoDir, 'difflab.yaml'), 'utf8')
    expect(manifest).toContain('schemaVersion: 2')
    expect(manifest).toContain('workspace:')
    expect(manifest).toContain('id: LEG')
    expect(
      await readFile(join(repoDir, '.difflab', 'plans', '261101-demo', 'PLAN.md'), 'utf8'),
    ).toBe('# Preserved Plan\n')
    expect(recheck.stdout).toContain('No pending Difflab taxonomy migrations')
  })
})

describe('given local workspaces promoted to a remote organization', () => {
  it('when a local workspace key mismatches an existing remote workspace, then org push blocks cleanly until resolved via --map remap or personal-org push', async () => {
    // Arrange
    const ctx = await openContext('migrate--push-blocks-mismatch-supports-remap-and-personal-org')
    const conflictRepoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'conflict-repo',
      originUrl: 'https://github.com/acme/conflict-repo.git',
    })
    await ctx.runCli([
      'project',
      'add',
      'ALPHA',
      '--name',
      'Alpha Local',
      '--repo',
      'https://github.com/acme/alpha.git',
    ])
    await ctx.runCli([
      'project',
      'add',
      'BETA',
      '--name',
      'Beta Local',
      '--repo',
      'https://github.com/acme/conflict-repo.git',
    ])
    await ctx.runCli(['init', 'BETA'], { cwd: conflictRepoDir })
    await mkdir(join(conflictRepoDir, '.difflab', 'plans', '261204-local-beta'), {
      recursive: true,
    })
    await writeFile(
      join(conflictRepoDir, '.difflab', 'plans', '261204-local-beta', 'PLAN.md'),
      '# Local Beta Plan\n',
    )

    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const cloudApi = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: 'e2e-push-token',
      },
    })
    // Seed a conflicting remote workspace owning acme/conflict-repo in org-target
    await fetch(`${cloudApi.apiUrl}/api/workspaces`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer e2e-push-token',
        'x-difflab-org': 'org-target',
      },
      body: JSON.stringify({
        key: 'OTHER',
        name: 'Existing Remote Owner',
        repositoryUrls: ['https://github.com/acme/conflict-repo.git'],
      }),
    })

    const sharedOrgEnv = {
      DIFFLAB_MODE: undefined,
      DIFFLAB_API_URL: cloudApi.apiUrl,
      DIFFLAB_API_TOKEN: 'e2e-push-token',
      DIFFLAB_ORG: 'org-target',
    }
    const personalOrgEnv = {
      ...sharedOrgEnv,
      DIFFLAB_ORG: 'alice-personal',
    }

    // Act 1: push to org-target blocks due to BETA vs OTHER mismatch (zero remote mutations)
    const blockedPush = await ctx.runCli(['migrate', '--push'], {
      cwd: conflictRepoDir,
      env: sharedOrgEnv,
    })
    const sharedOrgBeforeResolve = await ctx.runCli(['workspace', 'list'], { env: sharedOrgEnv })

    // Act 2: push to personal org succeeds without appearing in shared org-target
    const personalPush = await ctx.runCli(['migrate', '--push'], {
      cwd: conflictRepoDir,
      env: personalOrgEnv,
    })
    const personalOrgWorkspaces = await ctx.runCli(['workspace', 'list'], { env: personalOrgEnv })

    // Act 3: push to org-target with explicit --map BETA=OTHER merges local artifacts and succeeds idempotently
    const remappedPush = await ctx.runCli(['migrate', '--push', '--map', 'BETA=OTHER'], {
      cwd: conflictRepoDir,
      env: sharedOrgEnv,
    })
    const repeatPush = await ctx.runCli(['migrate', '--push', '--map', 'BETA=OTHER'], {
      cwd: conflictRepoDir,
      env: sharedOrgEnv,
    })
    const sharedOrgAfter = await ctx.runCli(['workspace', 'list'], { env: sharedOrgEnv })
    const localAfter = await ctx.runCli(['workspace', 'list'])

    // Assert 1: blocked push made zero remote mutations and showed both resolution paths
    expect(blockedPush.exitCode).toBe(1)
    expect(blockedPush.stderr).toContain('Blocked push to organization')
    expect(blockedPush.stderr).toContain('--map BETA=OTHER')
    expect(blockedPush.stderr).toContain('DIFFLAB_ORG=<personal-org>')
    expect(sharedOrgBeforeResolve.stdout).not.toContain('ALPHA')

    // Assert 2: personal org received both local workspaces without leaking into org-target
    expect(personalPush.exitCode).toBe(0)
    expect(personalOrgWorkspaces.stdout).toContain('ALPHA\tAlpha Local')
    expect(personalOrgWorkspaces.stdout).toContain('BETA\tBeta Local')

    // Assert 3: explicit remap updated repo manifest/symlink, preserved local plans, and stayed idempotent
    expect(remappedPush.exitCode).toBe(0)
    expect(remappedPush.stdout).toContain('Imported workspace ALPHA')
    expect(remappedPush.stdout).toContain(
      'Remapped local workspace BETA -> existing remote workspace OTHER',
    )
    expect(repeatPush.exitCode).toBe(0)
    expect(sharedOrgAfter.stdout).toContain('ALPHA\tAlpha Local')
    expect(sharedOrgAfter.stdout).toContain('OTHER\tExisting Remote Owner')
    expect(sharedOrgAfter.stdout).not.toContain('BETA\t')
    expect(await readFile(join(conflictRepoDir, 'difflab.yaml'), 'utf8')).toContain('id: OTHER')
    expect(
      await readFile(
        join(conflictRepoDir, '.difflab', 'plans', '261204-local-beta', 'PLAN.md'),
        'utf8',
      ),
    ).toBe('# Local Beta Plan\n')
    expect(localAfter.stdout).toContain('ALPHA\tAlpha Local')
    expect(localAfter.stdout).toContain('BETA\tBeta Local')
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
