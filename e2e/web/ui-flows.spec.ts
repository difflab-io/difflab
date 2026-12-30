import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

// Tests -----------------------------------------------------------------------
describe('given difflab-web in local mode with structured logs.jsonl and legacy logs.txt flows', () => {
  it('when fetching Flows SSR pages, then structured logs.jsonl and legacy logs.txt both render cleanly', async () => {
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

    const flowsRoot = join(
      ctx.difflabHome,
      'workspaces',
      'FLW1',
      'github.com--difflab-io--difflab',
      'flows',
    )
    const jsonlFlowDir = join(flowsRoot, '261228-autospec-jsonl')
    await mkdir(jsonlFlowDir, { recursive: true })
    await writeFile(
      join(jsonlFlowDir, 'FLOW.md'),
      '# Flow run: autospec\n\n- **Status:** completed\n\n- [x] 1. implement\n',
      'utf8',
    )
    await writeFile(
      join(jsonlFlowDir, 'logs.jsonl'),
      `${JSON.stringify({
        ts: '2026-12-28T19:00:00.000Z',
        msg: 'Step 1 structured JSONL complete',
        level: 'info',
        event: 'step.completed',
        phase: 'implement',
      })}\n`,
      'utf8',
    )

    const legacyFlowDir = join(flowsRoot, '261205-autospec-legacy')
    await mkdir(legacyFlowDir, { recursive: true })
    await writeFile(
      join(legacyFlowDir, 'FLOW.md'),
      '# Flow run: legacy-autospec\n\n- **Status:** completed\n\n- [x] 1. prepare-branch\n',
      'utf8',
    )
    await writeFile(
      join(legacyFlowDir, 'logs.txt'),
      '[261205 14:00:00]: Step 1 legacy complete\n',
      'utf8',
    )

    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const jsonlRes = await fetch(`${server.serverUrl}/sid/FLW1/flows/261228-autospec-jsonl`)
    const jsonlHtml = await jsonlRes.text()
    const legacyRes = await fetch(`${server.serverUrl}/sid/FLW1/flows/261205-autospec-legacy`)
    const legacyHtml = await legacyRes.text()

    // Assert
    expect(jsonlRes.status).toBe(200)
    expect(jsonlHtml).toContain('Flow run: autospec')
    expect(jsonlHtml).toContain('relativePath:"logs.jsonl"')
    expect(jsonlHtml).toContain('Step 1 structured JSONL complete')

    expect(legacyRes.status).toBe(200)
    expect(legacyHtml).toContain('Flow run: legacy-autospec')
    expect(legacyHtml).toContain('relativePath:"logs.txt"')
    expect(legacyHtml).toContain('Step 1 legacy complete')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await activeCtx?.cleanup()
  activeCtx = null
})
