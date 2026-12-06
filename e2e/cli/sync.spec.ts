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
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
