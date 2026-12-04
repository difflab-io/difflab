import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('cli', 'migrate', label)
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
  it('when running difflab migrate --push repeatedly and with remote conflicts, then transfers are idempotent and local data stays intact', async () => {
    // Arrange
    const ctx = await openContext('migrate--push-idempotent-and-conflict-safe')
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

    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const cloudApi = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: 'e2e-push-token',
      },
    })
    // Seed a conflicting remote workspace owning acme/conflict-repo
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

    const remoteEnv = {
      DIFFLAB_MODE: undefined,
      DIFFLAB_API_URL: cloudApi.apiUrl,
      DIFFLAB_API_TOKEN: 'e2e-push-token',
      DIFFLAB_ORG: 'org-target',
    }

    // Act
    const firstPush = await ctx.runCli(['migrate', '--push'], { env: remoteEnv })
    const secondPush = await ctx.runCli(['migrate', '--push'], { env: remoteEnv })
    const localAfter = await ctx.runCli(['workspace', 'list'])
    const remoteAfter = await ctx.runCli(['workspace', 'list'], { env: remoteEnv })

    // Assert
    expect(firstPush.exitCode).toBe(0)
    expect(firstPush.stdout).toContain('Imported workspace ALPHA')
    expect(firstPush.stdout).toContain('Conflict importing workspace BETA')
    expect(secondPush.exitCode).toBe(0)
    expect(secondPush.stdout).toContain('1 already present')
    expect(localAfter.stdout).toContain('ALPHA\tAlpha Local')
    expect(localAfter.stdout).toContain('BETA\tBeta Local')
    expect(remoteAfter.stdout).toContain('ALPHA\tAlpha Local')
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
