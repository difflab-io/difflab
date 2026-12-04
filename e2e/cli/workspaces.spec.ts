import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { lstatOrNull } from 'utils/fsx'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('cli', 'workspaces', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('when running workspace commands', () => {
  it('workspace list should print No workspaces yet. given no workspaces exist', async () => {
    // Arrange
    const ctx = await openContext('workspace-list--empty-when-no-workspaces')

    // Act
    const result = await ctx.runCli(['workspace', 'list'])

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe('No workspaces yet.')
  })

  it('workspace add should not be exposed as a CLI command (workspace creation is API-only)', async () => {
    // Arrange
    const ctx = await openContext('workspace-add--not-exposed-on-cli')

    // Act
    const result = await ctx.runCli([
      'workspace',
      'add',
      'DEMO',
      '--name',
      'Demo',
      '--repo',
      'https://github.com/acme/demo',
    ])

    // Assert
    expect(result.exitCode).not.toBe(0)
  })

  it('deprecated project add and workspace list should persist canonical URLs directly to local.sqlite in local mode', async () => {
    // Arrange
    const ctx = await openContext('workspace-list--local-sqlite-and-canonical-urls')

    // Act
    const addResult = await ctx.runCli([
      'project',
      'add',
      'cli',
      '--name',
      'CLI Workspace',
      '--repo',
      'git@github.com:difflab-io/difflab.git',
    ])
    const listResult = await ctx.runCli(['workspace', 'list'])
    const legacyListResult = await ctx.runCli(['project', 'list'])

    // Assert
    expect(addResult.exitCode).toBe(0)
    expect(addResult.stdout).toContain('Created workspace CLI Workspace (CLI)')
    expect(addResult.stderr).toContain('deprecated')
    expect(listResult.stdout).toContain('CLI\tCLI Workspace')
    expect(listResult.stdout).toContain('  https://github.com/difflab-io/difflab')
    expect(legacyListResult.stdout).toContain('CLI\tCLI Workspace')
    expect(legacyListResult.stderr).toContain('deprecated')
    expect(await lstatOrNull(join(ctx.difflabHome, 'local.sqlite'))).not.toBeNull()
  })

  it('workspace list should scope to the remote organization via DIFFLAB_ORG without creating local.sqlite', async () => {
    // Arrange
    const ctx = await openContext('workspace-list--remote-org-without-local-sqlite')
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const cloudApi = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: 'e2e-cloud-token',
        DIFFLAB_LATEST_CLIENT_VERSION: '9.9.9',
      },
    })
    const remoteEnv = {
      DIFFLAB_MODE: undefined,
      DIFFLAB_API_URL: cloudApi.apiUrl,
      DIFFLAB_API_TOKEN: 'e2e-cloud-token',
      DIFFLAB_ORG: 'org-remote-cli',
    }

    // Act
    const createRes = await fetch(`${cloudApi.apiUrl}/api/workspaces`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer e2e-cloud-token',
        'x-difflab-org': 'org-remote-cli',
      },
      body: JSON.stringify({
        key: 'CLOUD1',
        name: 'Cloud Remote Workspace',
        repositoryUrls: ['https://github.com/acme/cloud-service.git'],
      }),
    })
    expect(createRes.status).toBe(201)

    const listResult = await ctx.runCli(['workspace', 'list'], { env: remoteEnv })
    const otherOrgList = await ctx.runCli(['workspace', 'list'], {
      env: { ...remoteEnv, DIFFLAB_ORG: 'org-empty' },
    })

    // Assert
    expect(listResult.exitCode).toBe(0)
    expect(listResult.stderr).toContain('9.9.9')
    expect(listResult.stdout).toContain('CLOUD1\tCloud Remote Workspace')
    expect(otherOrgList.stdout.trim()).toBe('No workspaces yet.')
    expect(await lstatOrNull(join(ctx.difflabHome, 'local.sqlite'))).toBeNull()
  })

  it('workspace list should exit 1 with upgrade guidance when server returns 426 Upgrade Required', async () => {
    // Arrange
    const ctx = await openContext('workspace-list--exit-1-given-426-upgrade-required')
    const server = await ctx.startApiServer({
      mode: 'local',
      env: {
        DIFFLAB_MIN_CLIENT_VERSION: '9.0.0',
        DIFFLAB_LATEST_CLIENT_VERSION: '9.1.0',
      },
    })

    // Act
    const result = await ctx.runCli(['workspace', 'list'], {
      env: {
        DIFFLAB_MODE: undefined,
        DIFFLAB_API_URL: server.apiUrl,
      },
    })

    // Assert
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('9.0.0')
    expect(result.stderr).toContain('npm install -g @difflab/difflab-cli@latest')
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
