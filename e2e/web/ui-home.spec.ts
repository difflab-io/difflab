import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'ui-home-e2e-token'
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given reserved handle paths on [owner=owner]', () => {
  it('when requesting /wiki/PROJ1 or /git/PROJ1, then the route matcher returns 404 without matching a workspace', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-home', 'reserved-route--404')
    activeCtx = ctx
    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const wikiRes = await fetch(`${server.serverUrl}/wiki/PROJ1`)
    const gitRes = await fetch(`${server.serverUrl}/git/PROJ1`)

    // Assert
    expect(wikiRes.status).toBe(404)
    expect(gitRes.status).toBe(404)
  })
})

describe('given difflab-web in local mode with a scaffolded workspace on disk', () => {
  it('when fetching Home SSR page, then it renders linked repositories and recent plan without an account switcher', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-home', 'local-home-ssr')
    activeCtx = ctx
    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
    await db.workspaces.createWorkspace(
      'HOME1',
      'Local Home Workspace',
      ['https://github.com/difflab-io/difflab'],
      { organizationId: 'local', userId: null },
    )
    await db.close()

    const planDir = join(
      ctx.difflabHome,
      'workspaces',
      'HOME1',
      'github.com--difflab-io--difflab',
      'plans',
      '261205-home-plan',
    )
    await mkdir(planDir, { recursive: true })
    await writeFile(join(planDir, 'PLAN.md'), '# Home Demo Plan\n\n- **Status:** draft\n', 'utf8')

    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const res = await fetch(`${server.serverUrl}/sid/HOME1`)
    const html = await res.text()
    const repoRes = await fetch(
      `${server.serverUrl}/sid/HOME1?repoFilter=${encodeURIComponent('github.com--difflab-io--difflab')}`,
    )
    const repoHtml = await repoRes.text()
    const profileRes = await fetch(`${server.serverUrl}/user/profile`)
    const profileHtml = await profileRes.text()

    // Assert
    expect(res.status).toBe(200)
    expect(html).toContain('Local Home Workspace')
    expect(html).toContain('difflab-io/difflab')
    expect(html).toContain('data-repo-forge="github"')
    expect(html).toContain('Home Demo Plan')
    expect(html).not.toContain('data-testid="account-switcher"')

    expect(repoRes.status).toBe(200)
    expect(repoHtml).toContain('All repositories')
    expect(repoHtml).toContain('1 active')

    expect(profileRes.status).toBe(200)
    expect(profileHtml).toContain('aria-label="Workspace sections"')
    expect(profileHtml).toContain('data-testid="sync-status-card"')
  })
})

describe('given difflab-web in cloud mode with public and private workspaces', () => {
  it('when an unauthenticated visitor requests private vs public workspace Home pages, then private redirects and public renders read-only HTML', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-home', 'cloud-public-private-home')
    activeCtx = ctx
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

    const db = await DifflabDb.fromConfig({
      dialect: 'postgres',
      connectionString: pgServer.connectionString,
    })
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    const personal = await db.organizations.createPersonalAccount({
      userId: alice.id,
      handle: 'alice',
    })
    await db.workspaces.createWorkspace(
      'PRIV1',
      'Private WS',
      [],
      { organizationId: personal.organization.id, userId: alice.id },
      'private',
    )
    await db.workspaces.createWorkspace(
      'PUB1',
      'Public WS',
      ['https://github.com/difflab-io/public-repo'],
      { organizationId: personal.organization.id, userId: alice.id },
      'public',
    )
    await db.close()

    const server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: TOKEN,
      },
    })

    // Act
    const privRes = await fetch(`${server.serverUrl}/alice/PRIV1`, { redirect: 'manual' })
    const pubRes = await fetch(`${server.serverUrl}/alice/PUB1`)
    const pubHtml = await pubRes.text()

    // Assert
    expect(privRes.status).toBe(302)
    expect(pubRes.status).toBe(200)
    expect(pubHtml).toContain('Public WS')
    expect(pubHtml).toContain('github.com--difflab-io--public-repo')
    expect(pubHtml).toContain('data-testid="account-switcher"')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
