import { mkdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises'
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

describe('given a local Difflab store containing legacy logs.txt progress logs', () => {
  it('when running bare difflab migrate without --logs, then legacy logs.txt files remain untouched', async () => {
    // Arrange
    const ctx = await openContext('migrate--logs-optin-default-untouched')
    const flowDir = join(
      ctx.difflabHome,
      'workspaces',
      'MAIN',
      'github.com--acme--app',
      'flows',
      '261215-autospec',
    )
    await mkdir(flowDir, { recursive: true })
    await writeFile(join(flowDir, 'logs.txt'), '[261215 09:00:00]: Step 1 started\n', 'utf8')

    // Act
    const result = await ctx.runCli(['migrate'])

    // Assert
    expect(result.exitCode).toBe(0)
    expect(await Bun.file(join(flowDir, 'logs.jsonl')).exists()).toBe(false)
    expect(await Bun.file(join(flowDir, 'logs.txt')).exists()).toBe(true)
  })

  it('when running difflab migrate --logs --check, then eligible files are reported without modifying disk', async () => {
    // Arrange
    const ctx = await openContext('migrate--logs-check-dry-run')
    const planDir = join(
      ctx.difflabHome,
      'workspaces',
      'MAIN',
      'github.com--acme--app',
      'plans',
      '261215-demo',
    )
    await mkdir(planDir, { recursive: true })
    await writeFile(
      join(planDir, 'logs.txt'),
      '[261215 09:00:00]: Phase 1 started\n2026-12-15T09:10:00Z [info] Phase 1 complete\n',
      'utf8',
    )

    // Act
    const result = await ctx.runCli(['migrate', '--logs', '--check'])

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('1 eligible')
    expect(result.stdout).toContain('logs.txt ->')
    expect(await Bun.file(join(planDir, 'logs.jsonl')).exists()).toBe(false)
  })

  it('when running difflab migrate --logs, then sibling UTC logs.jsonl preserves mtime, offset timestamps, and fallback lines idempotently', async () => {
    // Arrange
    const ctx = await openContext('migrate--logs-apply-idempotent')
    const flowDir = join(
      ctx.difflabHome,
      'workspaces',
      'MAIN',
      'github.com--acme--app',
      'flows',
      '261215-autospec',
    )
    await mkdir(flowDir, { recursive: true })
    const legacyPath = join(flowDir, 'logs.txt')
    const jsonlPath = join(flowDir, 'logs.jsonl')
    await writeFile(
      legacyPath,
      [
        '[261215 09:00:00]: Step 1 started',
        'raw stdout line',
        '[260230 12:00:00]: impossible calendar date preserved as legacy line',
        '2026-12-15T04:15:00-05:00 [warn] Step 1 warning',
      ].join('\n'),
      'utf8',
    )
    const preservedTime = new Date('2026-12-15T09:16:00.000Z')
    await utimes(legacyPath, preservedTime, preservedTime)

    // Act
    const first = await ctx.runCli(['migrate', '--logs'])
    const second = await ctx.runCli(['migrate', '--logs'])

    // Assert
    expect(first.exitCode).toBe(0)
    expect(second.exitCode).toBe(0)
    expect(first.stdout).toContain('1 converted')
    expect(second.stdout).toContain('No legacy logs.txt files converted')
    expect(second.stdout).toContain('1 already have logs.jsonl')
    expect(await Bun.file(legacyPath).exists()).toBe(true)
    expect(await Bun.file(jsonlPath).exists()).toBe(true)

    const lines = (await readFile(jsonlPath, 'utf8')).trimEnd().split('\n')
    expect(lines).toHaveLength(4)
    const parsed = lines.map(
      (line) => JSON.parse(line) as { ts: string; msg: string; level?: string; event?: string },
    )
    expect(parsed[0]).toEqual({ ts: '2026-12-15T09:00:00.000Z', msg: 'Step 1 started' })
    expect(parsed[1]).toEqual({
      ts: '2026-12-15T09:00:00.000Z',
      msg: 'raw stdout line',
      event: 'legacy_line',
    })
    expect(parsed[2]).toEqual({
      ts: '2026-12-15T09:00:00.000Z',
      msg: '[260230 12:00:00]: impossible calendar date preserved as legacy line',
      event: 'legacy_line',
    })
    expect(parsed[3]).toEqual({
      ts: '2026-12-15T09:15:00.000Z',
      msg: 'Step 1 warning',
      level: 'warn',
    })

    const jsonlStat = await stat(jsonlPath)
    expect(Math.abs(jsonlStat.mtime.getTime() - preservedTime.getTime())).toBeLessThan(2000)
  })

  it('when running difflab migrate --logs --remove-legacy, then verified legacy logs.txt is removed after writing logs.jsonl', async () => {
    // Arrange
    const ctx = await openContext('migrate--logs-remove-legacy')
    const flowDir = join(
      ctx.difflabHome,
      'workspaces',
      'MAIN',
      'github.com--acme--app',
      'flows',
      '261215-autospec',
    )
    await mkdir(flowDir, { recursive: true })
    const legacyPath = join(flowDir, 'logs.txt')
    const jsonlPath = join(flowDir, 'logs.jsonl')
    await writeFile(legacyPath, '[261215 09:00:00]: Step 1 started\n', 'utf8')

    // Act
    const result = await ctx.runCli(['migrate', '--logs', '--remove-legacy'])

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('1 legacy logs.txt removed')
    expect(await Bun.file(jsonlPath).exists()).toBe(true)
    expect(await Bun.file(legacyPath).exists()).toBe(false)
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
