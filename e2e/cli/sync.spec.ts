import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'cli-sync-e2e-token'
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given local mode', () => {
  it('when running difflab sync, then it prints a local-only notice and exits 0', async () => {
    // Arrange
    const ctx = await createE2EContext('cli', 'sync', 'local-mode--noop')
    activeCtx = ctx

    // Act
    const res = await ctx.runCli(['sync'], { env: { DIFFLAB_MODE: 'local' } })

    // Assert
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('Local mode has no remote sync configured.')
  })
})

describe('given cloud mode with PGlite and the S3 emulator', () => {
  it('when running two-way difflab sync across two checkouts, then files upload, download, and detect two-sided conflicts', async () => {
    // Arrange
    const ctx = await createE2EContext('cli', 'sync', 'two-way-sync-and-conflict')
    activeCtx = ctx
    const pgServer = await ctx.startPostgres()
    const s3 = await ctx.startS3Emulator()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

    const db = await DifflabDb.fromConfig({
      dialect: 'postgres',
      connectionString: pgServer.connectionString,
    })
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    const org = await db.organizations.createOrganization({
      slug: 'cloudvoyant',
      name: 'Cloudvoyant',
      ownerUserId: alice.id,
    })
    await db.workspaces.createWorkspace(
      'SYNCW',
      'Sync Workspace',
      ['https://github.com/difflab-io/sync-repo'],
      { organizationId: org.organization.id, userId: alice.id },
    )
    await db.close()

    const server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: TOKEN,
        DIFFLAB_STORAGE_PROVIDER: 's3',
        DIFFLAB_STORAGE_BUCKET: s3.bucket,
        DIFFLAB_STORAGE_REGION: s3.region,
        DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
        DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
        DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
        DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
      },
    })

    const env = {
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: server.apiUrl,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_ORG: org.organization.id,
      DIFFLAB_USER_ID: alice.id,
    }

    const repo1 = await createGitRepository(ctx.workspaceDir, {
      subpath: 'checkout-1',
      originUrl: 'https://github.com/difflab-io/sync-repo.git',
    })
    const init1 = await ctx.runCli(['init', 'SYNCW'], { cwd: repo1, env })
    expect(init1.exitCode).toBe(0)

    const planDir1 = join(repo1, '.difflab', 'plans', '261205-sync-demo')
    await mkdir(planDir1, { recursive: true })
    await writeFile(
      join(planDir1, 'PLAN.md'),
      '# Sync Demo Plan\n\n- **Status:** draft\n\nVersion 1.\n',
      'utf8',
    )

    // Act 1: upload from checkout 1
    const sync1 = await ctx.runCli(['sync', '--json'], { cwd: repo1, env })
    expect(sync1.exitCode).toBe(0)
    expect(JSON.parse(sync1.stdout).uploaded).toBe(1)

    // Act 2: dry-run reports zero pending changes
    const dryRun = await ctx.runCli(['sync', '--dry-run', '--json'], { cwd: repo1, env })
    expect(dryRun.exitCode).toBe(0)
    expect(JSON.parse(dryRun.stdout).uploads).toBe(0)
    expect(JSON.parse(dryRun.stdout).downloads).toBe(0)

    // Act 3: second checkout pulls cleanly using a separate DIFFLAB_HOME
    const home2 = join(ctx.rootDir, 'difflab-home-2')
    const repo2 = await createGitRepository(ctx.workspaceDir, {
      subpath: 'checkout-2',
      originUrl: 'https://github.com/difflab-io/sync-repo.git',
    })
    const env2 = { ...env, DIFFLAB_HOME: home2 }
    const init2 = await ctx.runCli(['init', 'SYNCW'], { cwd: repo2, env: env2 })
    expect(init2.exitCode).toBe(0)

    const sync2 = await ctx.runCli(['sync', '--json'], { cwd: repo2, env: env2 })
    expect(sync2.exitCode).toBe(0)
    expect(JSON.parse(sync2.stdout).downloaded).toBe(1)
    const pulledText = await readFile(
      join(repo2, '.difflab', 'plans', '261205-sync-demo', 'PLAN.md'),
      'utf8',
    )
    expect(pulledText).toContain('Version 1.')

    // Act 4: edit both sides -> conflict without --prefer, resolved with --prefer remote
    await writeFile(
      join(planDir1, 'PLAN.md'),
      '# Sync Demo Plan\n\n- **Status:** in progress\n\nVersion 2 from laptop 1.\n',
      'utf8',
    )
    const pushV2 = await ctx.runCli(['sync'], { cwd: repo1, env })
    expect(pushV2.exitCode).toBe(0)

    const planFile2 = join(repo2, '.difflab', 'plans', '261205-sync-demo', 'PLAN.md')
    await writeFile(
      planFile2,
      '# Sync Demo Plan\n\n- **Status:** draft\n\nConflicting local edit.\n',
      'utf8',
    )
    const conflictRes = await ctx.runCli(['sync'], { cwd: repo2, env: env2 })
    expect(conflictRes.exitCode).toBe(1)
    expect(await readFile(planFile2, 'utf8')).toContain('Conflicting local edit.')

    const resolveRes = await ctx.runCli(['sync', '--prefer', 'remote'], { cwd: repo2, env: env2 })
    expect(resolveRes.exitCode).toBe(0)
    expect(await readFile(planFile2, 'utf8')).toContain('Version 2 from laptop 1.')
  })

  it('when running difflab sync outside a Git repo across multiple global workspaces, then missing remote workspaces are auto-created, filters work, and a fresh machine pulls everything', async () => {
    // Arrange
    const ctx = await createE2EContext('cli', 'sync', 'global-store-auto-create-and-pull')
    activeCtx = ctx
    const pgServer = await ctx.startPostgres()
    const s3 = await ctx.startS3Emulator()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

    const db = await DifflabDb.fromConfig({
      dialect: 'postgres',
      connectionString: pgServer.connectionString,
    })
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    const bob = await db.users.createUser({ email: 'bob@example.com', displayName: 'Bob' })
    const org = await db.organizations.createOrganization({
      slug: 'cloudvoyant',
      name: 'Cloudvoyant',
      ownerUserId: alice.id,
    })
    await db.organizations.upsertMember({
      organizationId: org.organization.id,
      userId: bob.id,
      role: 'member',
    })
    await db.close()

    const server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: TOKEN,
        DIFFLAB_STORAGE_PROVIDER: 's3',
        DIFFLAB_STORAGE_BUCKET: s3.bucket,
        DIFFLAB_STORAGE_REGION: s3.region,
        DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
        DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
        DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
        DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
      },
    })

    const env = {
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: server.apiUrl,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_ORG: org.organization.id,
      DIFFLAB_USER_ID: alice.id,
    }

    // Seed two workspaces and repos directly under ~/.difflab/workspaces (no remote workspaces created yet!)
    // Also include a duplicate repo slug under BETA that is already under ALPHA to verify 409 repo-link conflicts don't block workspace creation.
    const alphaRepo1 = join(ctx.difflabHome, 'workspaces', 'ALPHA', 'github.com--difflab-io--one')
    const alphaRepo2 = join(ctx.difflabHome, 'workspaces', 'ALPHA', 'github.com--difflab-io--two')
    const betaRepo1 = join(ctx.difflabHome, 'workspaces', 'BETA', 'github.com--difflab-io--three')
    const betaSharedRepo = join(
      ctx.difflabHome,
      'workspaces',
      'BETA',
      'github.com--difflab-io--one',
    )
    await mkdir(join(alphaRepo1, 'plans', '261206-alpha-one', 'revisions', '1'), {
      recursive: true,
    })
    await mkdir(join(alphaRepo1, 'plans', '261206-alpha-one', '.hidden-dir'), { recursive: true })
    await mkdir(join(alphaRepo1, 'plans', '261206-alpha-one', '__pycache__'), { recursive: true })
    await mkdir(join(alphaRepo1, 'plans', '261206-alpha-one', 'node_modules', 'pkg'), {
      recursive: true,
    })
    await mkdir(join(alphaRepo2, 'reviews', '261206-alpha-two'), { recursive: true })
    await mkdir(join(betaRepo1, 'plans', '261206-beta-one'), { recursive: true })
    await mkdir(betaSharedRepo, { recursive: true })
    await writeFile(
      join(alphaRepo1, 'plans', '261206-alpha-one', 'PLAN.md'),
      '# Alpha One\n\n- **Status:** draft\n',
      'utf8',
    )
    await writeFile(
      join(alphaRepo1, 'plans', '261206-alpha-one', 'revisions', '1', '.complete'),
      '',
      'utf8',
    )
    await writeFile(join(alphaRepo1, 'plans', '261206-alpha-one', '.DS_Store'), 'junk', 'utf8')
    await writeFile(
      join(alphaRepo1, 'plans', '261206-alpha-one', '.hidden-dir', 'ignored.md'),
      '# Ignored\n',
      'utf8',
    )
    await writeFile(
      join(alphaRepo1, 'plans', '261206-alpha-one', '__pycache__', 'run.cpython-311.pyc'),
      'bytecode',
      'utf8',
    )
    await writeFile(
      join(alphaRepo1, 'plans', '261206-alpha-one', 'node_modules', 'pkg', 'index.js'),
      'module.exports = {}',
      'utf8',
    )
    await writeFile(
      join(alphaRepo2, 'reviews', '261206-alpha-two', 'REVIEW.md'),
      '# Alpha Two Review\n\n- **Status:** open\n',
      'utf8',
    )
    await writeFile(
      join(betaRepo1, 'plans', '261206-beta-one', 'PLAN.md'),
      '# Beta One\n\n- **Status:** draft\n',
      'utf8',
    )

    // Act 1: dry-run from a non-Git directory previews workspaces to create and filtered scope
    const filteredDryRun = await ctx.runCli(
      ['sync', '--dry-run', '--workspace', 'ALPHA', '--repo', 'difflab-io/one', '--json'],
      { cwd: ctx.rootDir, env },
    )
    expect(filteredDryRun.exitCode).toBe(0)
    const filteredDrySummary = JSON.parse(filteredDryRun.stdout) as {
      uploads: number
      workspacesToCreate: string[]
      targets: Array<{ workspaceKey: string; repoSlug: string }>
    }
    expect(filteredDrySummary.uploads).toBe(1)
    expect(filteredDrySummary.workspacesToCreate).toEqual(['ALPHA'])
    expect(filteredDrySummary.targets).toHaveLength(1)

    // Act 2: full global sync from non-Git directory auto-creates ALPHA & BETA and uploads all 3 files
    const globalSync = await ctx.runCli(['sync', '--json'], { cwd: ctx.rootDir, env })
    expect(globalSync.exitCode).toBe(0)
    const globalSummary = JSON.parse(globalSync.stdout) as {
      uploaded: number
      downloaded: number
      workspacesCreated: string[]
      targets: Array<{ workspaceKey: string; repoSlug: string; uploaded: number }>
    }
    expect(globalSummary.uploaded).toBe(3)
    expect(globalSummary.downloaded).toBe(0)
    expect(globalSummary.workspacesCreated.sort()).toEqual(['ALPHA', 'BETA'])
    expect(globalSummary.targets).toHaveLength(4)

    // Act 3: Bob (another team member in the same org) uploads his own plan to ALPHA/one
    const bobHome = join(ctx.rootDir, 'difflab-home-bob')
    const bobPlanDir = join(
      bobHome,
      'workspaces',
      'ALPHA',
      'github.com--difflab-io--one',
      'plans',
      '261206-bob-private',
    )
    await mkdir(bobPlanDir, { recursive: true })
    await writeFile(
      join(bobPlanDir, 'PLAN.md'),
      '# Bob Plan\n\n- **Status:** draft\n\nBelongs only to Bob.\n',
      'utf8',
    )
    const bobSync = await ctx.runCli(['sync', '--json'], {
      cwd: ctx.rootDir,
      env: { ...env, DIFFLAB_HOME: bobHome, DIFFLAB_USER_ID: bob.id },
    })
    expect(bobSync.exitCode).toBe(0)
    expect(JSON.parse(bobSync.stdout).uploaded).toBe(1)

    // Act 4: fresh machine for Alice pulls ALL 3 of Alice's artifacts across workspaces and NEVER pulls Bob's
    const freshHome = join(ctx.rootDir, 'difflab-home-fresh')
    const freshSync = await ctx.runCli(['sync', '--json'], {
      cwd: ctx.rootDir,
      env: { ...env, DIFFLAB_HOME: freshHome },
    })
    expect(freshSync.exitCode).toBe(0)
    const freshSummary = JSON.parse(freshSync.stdout) as {
      uploaded: number
      downloaded: number
      targets: Array<{ workspaceKey: string; repoSlug: string }>
    }
    expect(freshSummary.uploaded).toBe(0)
    expect(freshSummary.downloaded).toBe(3)
    expect(freshSummary.targets).toHaveLength(3)
    const freshBetaPlan = join(
      freshHome,
      'workspaces',
      'BETA',
      'github.com--difflab-io--three',
      'plans',
      '261206-beta-one',
      'PLAN.md',
    )
    expect(await readFile(freshBetaPlan, 'utf8')).toContain('# Beta One')
    await expect(
      readFile(
        join(
          freshHome,
          'workspaces',
          'ALPHA',
          'github.com--difflab-io--one',
          'plans',
          '261206-bob-private',
          'PLAN.md',
        ),
        'utf8',
      ),
    ).rejects.toThrow()

    // Act 5: concurrent remote edit in ALPHA/one + clean local edit in BETA/three
    // Machine 1 pushes a newer edit to ALPHA/one
    await writeFile(
      join(alphaRepo1, 'plans', '261206-alpha-one', 'PLAN.md'),
      '# Alpha One\n\n- **Status:** active\n\nNewer remote edit from agent 1.\n',
      'utf8',
    )
    const agent1Push = await ctx.runCli(['sync', '--json'], {
      cwd: ctx.rootDir,
      env,
    })
    expect(agent1Push.exitCode).toBe(0)
    expect(JSON.parse(agent1Push.stdout).uploaded).toBe(1)

    // Fresh machine edits ALPHA/one (conflicting!) AND adds a brand-new plan in BETA/three (clean!)
    const freshAlphaPlan = join(
      freshHome,
      'workspaces',
      'ALPHA',
      'github.com--difflab-io--one',
      'plans',
      '261206-alpha-one',
      'PLAN.md',
    )
    await writeFile(
      freshAlphaPlan,
      '# Alpha One\n\n- **Status:** draft\n\nConflicting local edit from agent 2.\n',
      'utf8',
    )
    const freshBetaNewDir = join(
      freshHome,
      'workspaces',
      'BETA',
      'github.com--difflab-io--three',
      'plans',
      '261206-beta-two',
    )
    await mkdir(freshBetaNewDir, { recursive: true })
    await writeFile(
      join(freshBetaNewDir, 'PLAN.md'),
      '# Beta Two\n\n- **Status:** draft\n\nClean additive plan.\n',
      'utf8',
    )

    const concurrentRes = await ctx.runCli(['sync', '--json'], {
      cwd: ctx.rootDir,
      env: { ...env, DIFFLAB_HOME: freshHome },
    })
    expect(concurrentRes.exitCode).toBe(1)
    const concurrentSummary = JSON.parse(concurrentRes.stdout) as {
      uploaded: number
      conflicts: number
    }
    expect(concurrentSummary.uploaded).toBe(1)
    expect(concurrentSummary.conflicts).toBe(1)
    expect(concurrentRes.stderr).toContain(
      'ALPHA/github.com--difflab-io--one: plan/261206-alpha-one/PLAN.md',
    )
    // Verify remote edit was NOT clobbered and local edit was preserved
    expect(await readFile(freshAlphaPlan, 'utf8')).toContain('Conflicting local edit from agent 2.')
    const verifyRemote = await ctx.runCli(['sync', '--prefer', 'remote', '--workspace', 'ALPHA'], {
      cwd: ctx.rootDir,
      env: { ...env, DIFFLAB_HOME: freshHome },
    })
    expect(verifyRemote.exitCode).toBe(0)
    expect(await readFile(freshAlphaPlan, 'utf8')).toContain('Newer remote edit from agent 1.')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
