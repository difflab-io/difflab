import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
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

describe('given local workspaces promoted to a remote organization with a conflicting workspace key', () => {
  let pushCtx: E2ETestContext
  let conflictRepoDir: string
  let sharedOrgEnv: Record<string, string | undefined>
  let personalOrgEnv: Record<string, string | undefined>

  beforeAll(async () => {
    pushCtx = await createE2EContext(
      'migrations',
      'migrate',
      'migrate--push-blocks-mismatch-supports-remap-and-personal-org',
    )
    conflictRepoDir = await createGitRepository(pushCtx.workspaceDir, {
      subpath: 'conflict-repo',
      originUrl: 'https://github.com/acme/conflict-repo.git',
    })
    await pushCtx.runCli([
      'project',
      'add',
      'ALPHA',
      '--name',
      'Alpha Local',
      '--repo',
      'https://github.com/acme/alpha.git',
    ])
    await pushCtx.runCli([
      'project',
      'add',
      'BETA',
      '--name',
      'Beta Local',
      '--repo',
      'https://github.com/acme/conflict-repo.git',
    ])
    await pushCtx.runCli(['init', 'BETA'], { cwd: conflictRepoDir })
    await mkdir(join(conflictRepoDir, '.difflab', 'plans', '261204-local-beta'), {
      recursive: true,
    })
    await writeFile(
      join(conflictRepoDir, '.difflab', 'plans', '261204-local-beta', 'PLAN.md'),
      '# Local Beta Plan\n',
    )

    const pgServer = await pushCtx.startPostgres()
    await pushCtx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const cloudApi = await pushCtx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: 'e2e-push-token',
      },
    })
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

    sharedOrgEnv = {
      DIFFLAB_MODE: undefined,
      DIFFLAB_API_URL: cloudApi.apiUrl,
      DIFFLAB_API_TOKEN: 'e2e-push-token',
      DIFFLAB_ORG: 'org-target',
    }
    personalOrgEnv = {
      ...sharedOrgEnv,
      DIFFLAB_ORG: 'alice-personal',
    }
  })

  afterAll(async () => {
    await pushCtx.cleanup()
  })

  it('when pushing without --map, then the push blocks with zero remote mutations and prints remap and personal-org guidance', async () => {
    // Act
    const blockedPush = await pushCtx.runCli(['migrate', '--push'], {
      cwd: conflictRepoDir,
      env: sharedOrgEnv,
    })
    const sharedOrgWorkspaces = await pushCtx.runCli(['workspace', 'list'], { env: sharedOrgEnv })

    // Assert
    expect(blockedPush.exitCode).toBe(1)
    expect(blockedPush.stderr).toContain('Blocked push to organization')
    expect(blockedPush.stderr).toContain('--map BETA=OTHER')
    expect(blockedPush.stderr).toContain('DIFFLAB_ORG=<personal-org>')
    expect(sharedOrgWorkspaces.stdout).not.toContain('ALPHA')
  })

  it('when pushing to a personal organization, then both local workspaces transfer without appearing in the shared organization', async () => {
    // Act
    const personalPush = await pushCtx.runCli(['migrate', '--push'], {
      cwd: conflictRepoDir,
      env: personalOrgEnv,
    })
    const personalOrgWorkspaces = await pushCtx.runCli(['workspace', 'list'], {
      env: personalOrgEnv,
    })
    const sharedOrgWorkspaces = await pushCtx.runCli(['workspace', 'list'], { env: sharedOrgEnv })

    // Assert
    expect(personalPush.exitCode).toBe(0)
    expect(personalOrgWorkspaces.stdout).toContain('ALPHA\tAlpha Local')
    expect(personalOrgWorkspaces.stdout).toContain('BETA\tBeta Local')
    expect(sharedOrgWorkspaces.stdout).not.toContain('ALPHA')
  })

  it('when pushing with --map BETA=OTHER, then local plans merge into OTHER, difflab.yaml updates, and re-running is idempotent', async () => {
    // Act
    const remappedPush = await pushCtx.runCli(['migrate', '--push', '--map', 'BETA=OTHER'], {
      cwd: conflictRepoDir,
      env: sharedOrgEnv,
    })
    const repeatPush = await pushCtx.runCli(['migrate', '--push', '--map', 'BETA=OTHER'], {
      cwd: conflictRepoDir,
      env: sharedOrgEnv,
    })
    const sharedOrgAfter = await pushCtx.runCli(['workspace', 'list'], { env: sharedOrgEnv })
    const localAfter = await pushCtx.runCli(['workspace', 'list'])

    // Assert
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
