import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'namespaces-e2e-token'
let activeCtx: E2ETestContext | null = null

async function startCloudWithSeededUser(label: string) {
  const ctx = await createE2EContext('web', 'namespaces-transfer', label)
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
  const teamOrg = await db.organizations.createOrganization({
    slug: 'cloudvoyant',
    name: 'Cloudvoyant',
    ownerUserId: alice.id,
  })
  await db.close()

  const server = await ctx.startApiServer({
    mode: 'cloud',
    env: {
      DATABASE_URL: pgServer.connectionString,
      DIFFLAB_API_TOKEN: TOKEN,
    },
  })
  return { ctx, server, alice, personal: personal.organization, teamOrg: teamOrg.organization }
}

function bearerHeaders(orgId: string): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    'x-difflab-org': orgId,
    'content-type': 'application/json',
  }
}

// Tests -----------------------------------------------------------------------
describe('given unified personal and organization namespaces', () => {
  it('when creating an organization with a reserved VCS or wiki handle, then it returns 400', async () => {
    // Arrange
    const { server, personal } = await startCloudWithSeededUser('reserved-handle--400')

    // Act
    const wikiRes = await fetch(`${server.apiUrl}/api/organizations`, {
      method: 'POST',
      headers: bearerHeaders(personal.id),
      body: JSON.stringify({ slug: 'wiki', name: 'Wiki Org' }),
    })
    const gitRes = await fetch(`${server.apiUrl}/api/organizations`, {
      method: 'POST',
      headers: bearerHeaders(personal.id),
      body: JSON.stringify({ slug: 'git', name: 'Git Org' }),
    })

    // Assert
    expect(wikiRes.status).toBe(400)
    expect(gitRes.status).toBe(400)
  })

  it('when creating an organization with a handle already owned by a personal account, then it returns 409', async () => {
    // Arrange
    const { server, personal } = await startCloudWithSeededUser('duplicate-personal-handle--409')

    // Act
    const res = await fetch(`${server.apiUrl}/api/organizations`, {
      method: 'POST',
      headers: bearerHeaders(personal.id),
      body: JSON.stringify({ slug: 'alice', name: 'Duplicate Alice' }),
    })

    // Assert
    expect(res.status).toBe(409)
  })

  it('when toggling workspace visibility between private and public, then unauthenticated namespace reads follow visibility', async () => {
    // Arrange
    const { server, personal } = await startCloudWithSeededUser('visibility-public-private')
    const createRes = await fetch(`${server.apiUrl}/api/workspaces`, {
      method: 'POST',
      headers: bearerHeaders(personal.id),
      body: JSON.stringify({ key: 'PROJ1', name: 'Project One', repositoryUrls: [] }),
    })
    expect(createRes.status).toBe(201)

    // Act (private)
    const privateRes = await fetch(`${server.apiUrl}/api/namespaces/alice/workspaces/PROJ1`)
    // Act (patch to public)
    const patchRes = await fetch(`${server.apiUrl}/api/workspaces/PROJ1`, {
      method: 'PATCH',
      headers: bearerHeaders(personal.id),
      body: JSON.stringify({ visibility: 'public' }),
    })
    const publicRes = await fetch(`${server.apiUrl}/api/namespaces/alice/workspaces/PROJ1`)

    // Assert
    expect(privateRes.status).toBe(401)
    expect(patchRes.status).toBe(200)
    expect(publicRes.status).toBe(200)
    const body = (await publicRes.json()) as { workspace: { key: string; visibility: string } }
    expect(body.workspace.key).toBe('PROJ1')
    expect(body.workspace.visibility).toBe('public')
  })

  it('when transferring a workspace from a personal account to a team org, then it moves cleanly and org-to-personal is blocked with 403', async () => {
    // Arrange
    const { server, personal, teamOrg } = await startCloudWithSeededUser('transfer-personal-to-org')
    await fetch(`${server.apiUrl}/api/workspaces`, {
      method: 'POST',
      headers: bearerHeaders(personal.id),
      body: JSON.stringify({
        key: 'MOVE1',
        name: 'Movable Workspace',
        repositoryUrls: ['https://github.com/difflab-io/move1'],
      }),
    })

    // Act (personal -> org)
    const transferRes = await fetch(`${server.apiUrl}/api/workspaces/MOVE1/transfer`, {
      method: 'POST',
      headers: bearerHeaders(personal.id),
      body: JSON.stringify({ targetOrganizationSlug: 'cloudvoyant' }),
    })
    const transferBody = (await transferRes.json()) as { workspace: { organizationId: string } }

    // Act (org -> personal should fail 403)
    const reverseRes = await fetch(`${server.apiUrl}/api/workspaces/MOVE1/transfer`, {
      method: 'POST',
      headers: bearerHeaders(teamOrg.id),
      body: JSON.stringify({ targetOrganizationSlug: 'alice' }),
    })

    // Assert
    expect(transferRes.status).toBe(200)
    expect(transferBody.workspace.organizationId).toBe(teamOrg.id)
    expect(reverseRes.status).toBe(403)
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
