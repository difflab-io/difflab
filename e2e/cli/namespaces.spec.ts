import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createGitRepository } from '../common/fixtures.js'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('cli', 'namespaces', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given local namespaces and CLI transfer boundaries', () => {
  it('when running difflab init in a local repository, then local_profile stores a normalized local handle', async () => {
    // Arrange
    const ctx = await openContext('local-profile--derived-on-init')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/difflab-io/local-handle-test.git',
    })
    const addRes = await ctx.runCli([
      'project',
      'add',
      'LPROF',
      '--name',
      'Local Profile Workspace',
      '--repo',
      'https://github.com/difflab-io/local-handle-test.git',
    ])
    expect(addRes.exitCode).toBe(0)

    // Act
    const initRes = await ctx.runCli(['init', 'LPROF'], { cwd: repoDir })
    const db = await DifflabDb.fromConfig({
      dialect: 'sqlite',
      path: join(ctx.difflabHome, 'local.sqlite'),
    })
    const profile = await db.localProfile.getLocalProfile()
    await db.close()

    // Assert
    expect(initRes.exitCode).toBe(0)
    expect(profile).not.toBeNull()
    expect(profile!.handle.length).toBeGreaterThanOrEqual(2)
  })

  it('when listing workspace subcommands with difflab workspace --help, then no standalone transfer command is exposed', async () => {
    // Arrange
    const ctx = await openContext('workspace-help--no-transfer-command')

    // Act
    const res = await ctx.runCli(['workspace', '--help'])

    // Assert
    expect(res.exitCode).toBe(0)
    expect(res.stdout).not.toContain('transfer')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
