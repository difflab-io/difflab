import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'cli-sync-e2e-token'

// Tests -----------------------------------------------------------------------
describe('given local mode', () => {
  let ctx: E2ETestContext

  beforeAll(async () => {
    ctx = await createE2EContext('cli', 'sync', 'local-mode--noop')
  })

  it('when running difflab sync, then it prints a local-only notice and exits 0', async () => {
    const res = await ctx.runCli(['sync'], { env: { DIFFLAB_MODE: 'local' } })

    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('Local mode has no remote sync configured.')
  })

  afterAll(async () => {
    await ctx?.cleanup()
  })
})

describe('given a cloud workspace synced across two local checkouts', () => {
  let ctx: E2ETestContext
  let env1: Record<string, string>
  let env2: Record<string, string>
  let repo1: string
  let repo2: string
  let planDir1: string
  let planFile2: string

  beforeAll(async () => {
    ctx = await createE2EContext('cli', 'sync', 'two-way-sync-and-conflict')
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

    env1 = {
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: server.apiUrl,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_ORG: org.organization.id,
      DIFFLAB_USER_ID: alice.id,
    }
    env2 = { ...env1, DIFFLAB_HOME: join(ctx.rootDir, 'difflab-home-2') }

    repo1 = await createGitRepository(ctx.workspaceDir, {
      subpath: 'checkout-1',
      originUrl: 'https://github.com/difflab-io/sync-repo.git',
    })
    repo2 = await createGitRepository(ctx.workspaceDir, {
      subpath: 'checkout-2',
      originUrl: 'https://github.com/difflab-io/sync-repo.git',
    })
    expect((await ctx.runCli(['init', 'SYNCW'], { cwd: repo1, env: env1 })).exitCode).toBe(0)
    expect((await ctx.runCli(['init', 'SYNCW'], { cwd: repo2, env: env2 })).exitCode).toBe(0)

    planDir1 = join(repo1, '.difflab', 'plans', '261205-sync-demo')
    planFile2 = join(repo2, '.difflab', 'plans', '261205-sync-demo', 'PLAN.md')
    await mkdir(planDir1, { recursive: true })
    await writeFile(
      join(planDir1, 'PLAN.md'),
      '# Sync Demo Plan\n\n- **Status:** draft\n\nVersion 1.\n',
      'utf8',
    )
  })

  describe('when uploading a new plan from checkout 1', () => {
    it('then sync uploads the plan', async () => {
      const res = await ctx.runCli(['sync', '--json'], { cwd: repo1, env: env1 })

      expect(res.exitCode).toBe(0)
      expect(JSON.parse(res.stdout).uploaded).toBe(1)
    })

    it('then a subsequent dry-run reports zero pending changes', async () => {
      const res = await ctx.runCli(['sync', '--dry-run', '--json'], { cwd: repo1, env: env1 })

      expect(res.exitCode).toBe(0)
      expect(JSON.parse(res.stdout).uploads).toBe(0)
      expect(JSON.parse(res.stdout).downloads).toBe(0)
    })
  })

  describe('when syncing from a second checkout on another machine', () => {
    it('then it downloads the uploaded plan', async () => {
      const res = await ctx.runCli(['sync', '--json'], { cwd: repo2, env: env2 })

      expect(res.exitCode).toBe(0)
      expect(JSON.parse(res.stdout).downloaded).toBe(1)
      expect(await readFile(planFile2, 'utf8')).toContain('Version 1.')
    })
  })

  describe('given conflicting edits on both checkouts', () => {
    beforeAll(async () => {
      await writeFile(
        join(planDir1, 'PLAN.md'),
        '# Sync Demo Plan\n\n- **Status:** in progress\n\nVersion 2 from laptop 1.\n',
        'utf8',
      )
      expect((await ctx.runCli(['sync'], { cwd: repo1, env: env1 })).exitCode).toBe(0)

      await writeFile(
        planFile2,
        '# Sync Demo Plan\n\n- **Status:** draft\n\nConflicting local edit.\n',
        'utf8',
      )
    })

    it('when syncing without --prefer, then it exits nonzero and preserves the local edit', async () => {
      const res = await ctx.runCli(['sync'], { cwd: repo2, env: env2 })

      expect(res.exitCode).toBe(1)
      expect(await readFile(planFile2, 'utf8')).toContain('Conflicting local edit.')
    })

    it('when syncing with --prefer remote, then it adopts the remote edit', async () => {
      const res = await ctx.runCli(['sync', '--prefer', 'remote'], { cwd: repo2, env: env2 })

      expect(res.exitCode).toBe(0)
      expect(await readFile(planFile2, 'utf8')).toContain('Version 2 from laptop 1.')
    })
  })

  afterAll(async () => {
    await ctx?.cleanup()
  })
})

describe('given multiple local global workspaces outside any Git repository', () => {
  let ctx: E2ETestContext
  let aliceEnv: Record<string, string>
  let bobId: string
  let alphaRepo1: string
  let freshHome: string
  let s3StoreDir: string

  beforeAll(async () => {
    ctx = await createE2EContext('cli', 'sync', 'global-store-auto-create-and-pull')
    const pgServer = await ctx.startPostgres()
    const s3 = await ctx.startS3Emulator()
    s3StoreDir = s3.storeDir
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

    const db = await DifflabDb.fromConfig({
      dialect: 'postgres',
      connectionString: pgServer.connectionString,
    })
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    const bob = await db.users.createUser({ email: 'bob@example.com', displayName: 'Bob' })
    bobId = bob.id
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

    aliceEnv = {
      DIFFLAB_MODE: 'cloud',
      DIFFLAB_API_URL: server.apiUrl,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_ORG: org.organization.id,
      DIFFLAB_USER_ID: alice.id,
    }
    freshHome = join(ctx.rootDir, 'difflab-home-fresh')

    // Seed two local workspaces (plus duplicate repo slug in BETA + dotfiles/__pycache__/node_modules)
    alphaRepo1 = join(ctx.difflabHome, 'workspaces', 'ALPHA', 'github.com--difflab-io--one')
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
  })

  it('when running a filtered dry-run, then it previews only the matching workspace and repository', async () => {
    const res = await ctx.runCli(
      ['sync', '--dry-run', '--workspace', 'ALPHA', '--repo', 'difflab-io/one', '--json'],
      { cwd: ctx.rootDir, env: aliceEnv },
    )

    expect(res.exitCode).toBe(0)
    const summary = JSON.parse(res.stdout) as {
      uploads: number
      workspacesToCreate: string[]
      targets: Array<{ workspaceKey: string; repoSlug: string }>
    }
    expect(summary.uploads).toBe(1)
    expect(summary.workspacesToCreate).toEqual(['ALPHA'])
    expect(summary.targets).toHaveLength(1)
  })

  it('when running a full global sync, then it auto-creates remote workspaces and skips hidden or ignored files', async () => {
    const res = await ctx.runCli(['sync', '--json'], { cwd: ctx.rootDir, env: aliceEnv })

    expect(res.exitCode).toBe(0)
    const summary = JSON.parse(res.stdout) as {
      uploaded: number
      downloaded: number
      workspacesCreated: string[]
      targets: Array<{ workspaceKey: string; repoSlug: string; uploaded: number }>
    }
    expect(summary.uploaded).toBe(3)
    expect(summary.downloaded).toBe(0)
    expect(summary.workspacesCreated.sort()).toEqual(['ALPHA', 'BETA'])
    expect(summary.targets).toHaveLength(4)
  })

  describe('given another team member uploads a plan to the same workspace', () => {
    beforeAll(async () => {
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
        env: { ...aliceEnv, DIFFLAB_HOME: bobHome, DIFFLAB_USER_ID: bobId },
      })
      expect(bobSync.exitCode).toBe(0)
      expect(JSON.parse(bobSync.stdout).uploaded).toBe(1)
    })

    it('when syncing on a fresh machine for Alice, then it downloads all of Alice artifacts and excludes Bob artifacts', async () => {
      const res = await ctx.runCli(['sync', '--json'], {
        cwd: ctx.rootDir,
        env: { ...aliceEnv, DIFFLAB_HOME: freshHome },
      })

      expect(res.exitCode).toBe(0)
      const summary = JSON.parse(res.stdout) as {
        uploaded: number
        downloaded: number
        targets: Array<{ workspaceKey: string; repoSlug: string }>
      }
      expect(summary.uploaded).toBe(0)
      expect(summary.downloaded).toBe(3)
      expect(summary.targets).toHaveLength(3)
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
    })
  })

  describe('given a conflicting remote edit in ALPHA and a clean additive plan in BETA', () => {
    let freshAlphaPlan: string

    beforeAll(async () => {
      await writeFile(
        join(alphaRepo1, 'plans', '261206-alpha-one', 'PLAN.md'),
        '# Alpha One\n\n- **Status:** active\n\nNewer remote edit from agent 1.\n',
        'utf8',
      )
      const pushRes = await ctx.runCli(['sync', '--json'], { cwd: ctx.rootDir, env: aliceEnv })
      expect(pushRes.exitCode).toBe(0)

      freshAlphaPlan = join(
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
    })

    it('when syncing without --prefer, then it uploads the clean plan and preserves both sides of the conflict', async () => {
      const res = await ctx.runCli(['sync', '--json'], {
        cwd: ctx.rootDir,
        env: { ...aliceEnv, DIFFLAB_HOME: freshHome },
      })

      expect(res.exitCode).toBe(1)
      const summary = JSON.parse(res.stdout) as { uploaded: number; conflicts: number }
      expect(summary.uploaded).toBe(1)
      expect(summary.conflicts).toBe(1)
      expect(res.stderr).toContain(
        'ALPHA/github.com--difflab-io--one: plan/261206-alpha-one/PLAN.md',
      )
      expect(await readFile(freshAlphaPlan, 'utf8')).toContain(
        'Conflicting local edit from agent 2.',
      )
    })

    it('when re-running with --prefer remote on ALPHA, then it adopts the newer remote edit', async () => {
      const res = await ctx.runCli(['sync', '--prefer', 'remote', '--workspace', 'ALPHA'], {
        cwd: ctx.rootDir,
        env: { ...aliceEnv, DIFFLAB_HOME: freshHome },
      })

      expect(res.exitCode).toBe(0)
      expect(await readFile(freshAlphaPlan, 'utf8')).toContain('Newer remote edit from agent 1.')
    })
  })

  describe('given a local batch artifact under .difflab/batches/ in ALPHA', () => {
    const batchContent = [
      '---',
      'title: Synced Batch Demo',
      'mode: plan',
      'status: in progress',
      'base_branch: main',
      '---',
      '',
      '# Synced Batch Demo',
      '',
      '## Waves',
      '',
      '### Wave 1: Shell',
      '',
      '- [ ] `tui-shell` — Unified TUI shell',
      '  - Status: `pending`',
      '  - Depends on: `none`',
      '',
    ].join('\n')
    const logContent = '[261221 12:00:00]: Batch created\n'

    it('when syncing from laptop 1 and downloading onto laptop 2, then BATCH.md and logs.jsonl appear in the remote bucket and round-trip with identical contents', async () => {
      // Arrange
      const batchDir1 = join(alphaRepo1, 'batches', '261221-batch-sync')
      await mkdir(batchDir1, { recursive: true })
      await writeFile(join(batchDir1, 'BATCH.md'), batchContent, 'utf8')
      await writeFile(join(batchDir1, 'logs.jsonl'), logContent, 'utf8')

      const remoteUserPrefix = join(
        s3StoreDir,
        'orgs',
        aliceEnv.DIFFLAB_ORG,
        'workspaces',
        'ALPHA',
        'repos',
        'github.com--difflab-io--one',
        'users',
        aliceEnv.DIFFLAB_USER_ID,
      )
      const laptop2RepoDir = join(freshHome, 'workspaces', 'ALPHA', 'github.com--difflab-io--one')

      const remoteBefore = await renderStorageSubtree(
        remoteUserPrefix,
        's3://difflab-e2e/orgs/<org>/workspaces/ALPHA/repos/github.com--difflab-io--one/users/<alice>/',
      )
      const laptop2Before = await renderStorageSubtree(
        laptop2RepoDir,
        'laptop-2: .difflab/ (workspaces/ALPHA/github.com--difflab-io--one/)',
      )

      // Act
      const uploadRes = await ctx.runCli(['sync', '--workspace', 'ALPHA', '--json'], {
        cwd: ctx.rootDir,
        env: aliceEnv,
      })
      const remoteAfterUpload = await renderStorageSubtree(
        remoteUserPrefix,
        's3://difflab-e2e/orgs/<org>/workspaces/ALPHA/repos/github.com--difflab-io--one/users/<alice>/',
      )

      const downloadRes = await ctx.runCli(['sync', '--workspace', 'ALPHA', '--json'], {
        cwd: ctx.rootDir,
        env: { ...aliceEnv, DIFFLAB_HOME: freshHome },
      })
      const laptop2AfterDownload = await renderStorageSubtree(
        laptop2RepoDir,
        'laptop-2: .difflab/ (workspaces/ALPHA/github.com--difflab-io--one/)',
      )

      const bucketSnapshot = [
        '=== BEFORE laptop-1 sync (remote S3 bucket) ===',
        remoteBefore,
        '',
        '=== AFTER laptop-1 upload (remote S3 bucket) ===',
        remoteAfterUpload,
        '',
        '=== BEFORE laptop-2 sync (fresh local store) ===',
        laptop2Before,
        '',
        '=== AFTER laptop-2 download (fresh local store) ===',
        laptop2AfterDownload,
        '',
      ].join('\n')
      await writeFile(join(ctx.rootDir, 's3-bucket-before-after.txt'), bucketSnapshot, 'utf8')

      // Assert
      expect(remoteBefore).not.toContain('batches/261221-batch-sync/BATCH.md')
      expect(uploadRes.exitCode).toBe(0)
      expect((JSON.parse(uploadRes.stdout) as { uploaded: number }).uploaded).toBe(2)
      expect(remoteAfterUpload).toContain('BATCH.md')
      expect(remoteAfterUpload).toContain('logs.jsonl')
      expect(downloadRes.exitCode).toBe(0)
      expect((JSON.parse(downloadRes.stdout) as { downloaded: number }).downloaded).toBe(2)

      const freshBatchDir = join(laptop2RepoDir, 'batches', '261221-batch-sync')
      expect(await readFile(join(freshBatchDir, 'BATCH.md'), 'utf8')).toBe(batchContent)
      expect(await readFile(join(freshBatchDir, 'logs.jsonl'), 'utf8')).toBe(logContent)
    })
  })

  describe('given a synced workspace with a missing remote artifact blob in object storage', () => {
    let previewHome: string
    let firstSync: Awaited<ReturnType<E2ETestContext['runCli']>>
    let secondSync: Awaited<ReturnType<E2ETestContext['runCli']>>

    beforeAll(async () => {
      previewHome = join(ctx.rootDir, 'difflab-home-preview-404')
      const missingRemoteBlob = join(
        s3StoreDir,
        'orgs',
        aliceEnv.DIFFLAB_ORG,
        'workspaces',
        'ALPHA',
        'repos',
        'github.com--difflab-io--one',
        'users',
        aliceEnv.DIFFLAB_USER_ID,
        'batches',
        '261221-batch-sync',
        'logs.jsonl',
      )
      await rm(missingRemoteBlob, { force: true })

      firstSync = await ctx.runCli(['sync', '--json'], {
        cwd: ctx.rootDir,
        env: { ...aliceEnv, DIFFLAB_HOME: previewHome },
      })
      secondSync = await ctx.runCli(['sync', '--json'], {
        cwd: ctx.rootDir,
        env: { ...aliceEnv, DIFFLAB_HOME: previewHome },
      })
    })

    it('when running difflab sync, then it warns on HTTP 404, skips the missing blob, and downloads intact artifacts across workspaces', async () => {
      expect(firstSync.exitCode).toBe(0)
      expect(firstSync.stderr).toContain('batch/261221-batch-sync/logs.jsonl')
      expect(firstSync.stderr).toContain('HTTP 404')

      const summary = JSON.parse(firstSync.stdout) as {
        downloaded: number
        skipped: number
      }
      expect(summary.skipped).toBe(1)
      expect(summary.downloaded).toBeGreaterThanOrEqual(4)

      const alphaRepoDir = join(previewHome, 'workspaces', 'ALPHA', 'github.com--difflab-io--one')
      const betaPlanPath = join(
        previewHome,
        'workspaces',
        'BETA',
        'github.com--difflab-io--three',
        'plans',
        '261206-beta-one',
        'PLAN.md',
      )
      expect(
        await readFile(join(alphaRepoDir, 'batches', '261221-batch-sync', 'BATCH.md'), 'utf8'),
      ).toContain('# Synced Batch Demo')
      expect(
        await lstatOrNull(join(alphaRepoDir, 'batches', '261221-batch-sync', 'logs.jsonl')),
      ).toBeNull()
      expect(await readFile(betaPlanPath, 'utf8')).toContain('# Beta One')

      const manifest = JSON.parse(
        await readFile(join(alphaRepoDir, '.sync-manifest.json'), 'utf8'),
      ) as Record<string, string>
      expect(manifest['batch/261221-batch-sync/BATCH.md']).toBeDefined()
      expect(manifest['batch/261221-batch-sync/logs.jsonl']).toBeUndefined()
    })

    it('when running difflab sync a second time, then it succeeds cleanly without blocking or corrupting the manifest', () => {
      expect(secondSync.exitCode).toBe(0)
      const summary = JSON.parse(secondSync.stdout) as {
        uploaded: number
        downloaded: number
        skipped: number
        unchanged: number
      }
      expect(summary.uploaded).toBe(0)
      expect(summary.downloaded).toBe(0)
      expect(summary.skipped).toBe(1)
      expect(summary.unchanged).toBeGreaterThanOrEqual(4)
    })
  })

  afterAll(async () => {
    await ctx?.cleanup()
  })
})

// Helpers ---------------------------------------------------------------------
async function renderStorageSubtree(rootDir: string, header: string): Promise<string> {
  const lines: string[] = [header]
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const visible = entries
      .filter((entry) => !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
    for (let i = 0; i < visible.length; i += 1) {
      const entry = visible[i]
      if (!entry) continue
      const isLast = i === visible.length - 1
      const branch = isLast ? '└── ' : '├── '
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        lines.push(`${prefix}${branch}${entry.name}/`)
        await walk(fullPath, `${prefix}${isLast ? '    ' : '│   '}`)
      } else if (entry.isFile()) {
        const bytes = await readFile(fullPath)
        const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 8)
        lines.push(`${prefix}${branch}${entry.name} (${bytes.byteLength} B, sha256:${digest})`)
      }
    }
  }
  await walk(rootDir, '')
  if (lines.length === 1) lines.push('(empty)')
  return lines.join('\n')
}
