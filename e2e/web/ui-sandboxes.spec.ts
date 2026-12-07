import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given difflab-web with the Sandboxes UI app', () => {
  it('when fetching /<owner>/sandboxes SSR page, then it renders the workstation mise.toml editor, Org Vault, and CLI attach commands', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-sandboxes', 'sandboxes-ssr')
    activeCtx = ctx
    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
    await db.close()

    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const res = await fetch(`${server.serverUrl}/sid/sandboxes`)
    const html = await res.text()

    // Assert
    expect(res.status).toBe(200)
    expect(html).toContain('Sandboxes')
    expect(html).toContain('Organization Sandbox')
    expect(html).toContain('Workstation Configuration')
    expect(html).toContain('Organization Vault')
    expect(html).toContain('difflab flow go tic-tac-toe --remote')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
