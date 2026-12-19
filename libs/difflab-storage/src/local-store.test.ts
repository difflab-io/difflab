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

  it('streams artifacts across workspaces with optional kind and file filters', async () => {
    const flowDir = join(rootDir, 'MAIN', 'github.com--org--repo', 'flows', '261214-auto')
    const planDir = join(rootDir, 'SIDE', 'github.com--me--tool', 'plans', '261214-plan')
    await mkdir(flowDir, { recursive: true })
    await mkdir(planDir, { recursive: true })
    await writeFile(
      join(flowDir, 'FLOW.md'),
      '# Flow: autospec\n\n- **Status:** Completed\n',
      'utf8',
    )
    await writeFile(join(flowDir, 'logs.txt'), '2026-12-14T00:00:00Z done\n', 'utf8')
    await writeFile(join(flowDir, 'extra.txt'), 'ignored when files filter is set\n', 'utf8')
    await writeFile(join(planDir, 'PLAN.md'), '# Side Plan\n', 'utf8')

    const store = localStore.open(rootDir)
    expect(await store.listWorkspaceKeys()).toEqual(['MAIN', 'SIDE'])

    const flows = []
    for await (const artifact of store.iterateArtifacts({
      kind: 'flow',
      files: ['FLOW.md', 'logs.txt'],
    })) {
      flows.push(artifact)
    }

    expect(flows).toHaveLength(1)
    expect(flows[0]).toMatchObject({
      workspaceKey: 'MAIN',
      repoSlug: 'github.com--org--repo',
      kind: 'flow',
      slug: '261214-auto',
      fileCount: 2,
    })
    expect(flows[0]?.files.map((f) => f.relativePath)).toEqual(['FLOW.md', 'logs.txt'])
  })

  it('returns identical title and status summaries for frontmatter and legacy Markdown-body artifacts', async () => {
    const fmDir = join(rootDir, 'MAIN', 'github.com--org--repo', 'plans', '261219-fm-plan')
    const legacyDir = join(rootDir, 'MAIN', 'github.com--org--repo', 'plans', '261219-legacy-plan')
    await mkdir(fmDir, { recursive: true })
    await mkdir(legacyDir, { recursive: true })
    await writeFile(
      join(fmDir, 'PLAN.md'),
      '---\nstatus: completed\nbranch: feature/diff-386\n---\n\n# Parity Plan\n\nBody.\n',
      'utf8',
    )
    await writeFile(
      join(legacyDir, 'PLAN.md'),
      '# Parity Plan\n\n- **Status:** completed\n- **Branch:** feature/diff-386\n\nBody.\n',
      'utf8',
    )

    const store = localStore.open(rootDir)
    const summaries = await store.listArtifacts('MAIN', { kind: 'plan', status: 'completed' })
    const bySlug = new Map(summaries.map((item) => [item.slug, item]))

    expect(summaries).toHaveLength(2)
    expect(bySlug.get('261219-fm-plan')).toMatchObject({
      title: 'Parity Plan',
      status: 'completed',
    })
    expect(bySlug.get('261219-legacy-plan')).toMatchObject({
      title: 'Parity Plan',
      status: 'completed',
    })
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
