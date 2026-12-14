import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localStore } from './local-store.js'

// Setup -----------------------------------------------------------------------
let rootDir = ''

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'difflab-local-store-'))
})

// Tests -----------------------------------------------------------------------
describe('given a localStore opened on a workspaces directory', () => {
  it('lists and reads artifact summaries and files with parsed title and status', async () => {
    const planDir = join(rootDir, 'MAIN', 'github.com--org--repo', 'plans', '261214-demo')
    await mkdir(planDir, { recursive: true })
    await writeFile(
      join(planDir, 'PLAN.md'),
      '# Demo Plan\n\n- **Status:** In Progress\n\nBody text.\n',
      'utf8',
    )

    const store = localStore.open(rootDir)
    const summaries = await store.listArtifacts('MAIN', { kind: 'plan' })

    expect(summaries).toHaveLength(1)
    expect(summaries[0]).toMatchObject({
      workspaceKey: 'MAIN',
      repoSlug: 'github.com--org--repo',
      kind: 'plan',
      slug: '261214-demo',
      title: 'Demo Plan',
      status: 'In Progress',
      fileCount: 1,
    })

    const detail = await store.readArtifact('MAIN', 'plan', 'github.com--org--repo', '261214-demo')
    expect(detail?.files).toHaveLength(1)
    expect(detail?.files[0]?.relativePath).toBe('PLAN.md')
  })

  it('returns empty results when workspace directory does not exist', async () => {
    const store = localStore.open(rootDir)
    expect(await store.listArtifacts('MISSING')).toEqual([])
    expect(await store.readArtifact('MISSING', 'plan', 'repo', 'slug')).toBeNull()
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (rootDir) {
    await rm(rootDir, { recursive: true, force: true })
  }
})
