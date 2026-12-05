import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given difflab-web in local mode with a scaffolded flow run on disk', () => {
  it('when fetching Flows SSR page, then it renders FLOW.md and logs.txt', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-flows', 'local-flows-ssr')
    activeCtx = ctx
    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
    await db.workspaces.createWorkspace('FLW1', 'Flows WS', [], {
      organizationId: 'local',
      userId: null,
    })
    await db.close()

    const flowDir = join(
      ctx.difflabHome,
      'workspaces',
      'FLW1',
      'github.com--difflab-io--difflab',
      'flows',
      '261205-autospec',
    )
    await mkdir(flowDir, { recursive: true })
    await writeFile(
      join(flowDir, 'FLOW.md'),
      '# Flow run: autospec\n\n- **Status:** completed\n\n- [x] 1. prepare-branch\n',
      'utf8',
    )
    await writeFile(join(flowDir, 'logs.txt'), '[261205 14:00:00]: Step 1 complete\n', 'utf8')

    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const res = await fetch(`${server.serverUrl}/sid/FLW1/flows`)
    const html = await res.text()

    // Assert
    expect(res.status).toBe(200)
    expect(html).toContain('Flow run: autospec')
    expect(html).toContain('Step 1 complete')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
