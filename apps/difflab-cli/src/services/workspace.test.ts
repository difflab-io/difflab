import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { lstat, mkdir, mkdtemp, readlink, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DifflabClient } from 'difflab-client-ts'
import type { DifflabPaths } from 'difflab-config'
import { ensureWorkspaceStoreMigrated } from '../workspaces/repo-store.js'
import { WorkspaceService } from './workspace.js'

// Setup -----------------------------------------------------------------------
let stateRoot = ''

beforeEach(async () => {
  stateRoot = await mkdtemp(join(tmpdir(), 'difflab-cli-workspace-'))
})

// Tests -----------------------------------------------------------------------
describe('given a store where projects/ is a real directory and workspaces is a symlink to projects', () => {
  it('then WorkspaceService.discoverLocalTargets follows the symlink and returns all targets', async () => {
    // Arrange
    const projectsRoot = join(stateRoot, 'projects')
    const workspacesRoot = join(stateRoot, 'workspaces')
    await mkdir(join(projectsRoot, 'DIFFLAB', 'github.com--difflab-io--difflab'), {
      recursive: true,
    })
    await mkdir(join(projectsRoot, 'SIDE', 'github.com--skapoor8--mmdtoimg'), {
      recursive: true,
    })
    await symlink('projects', workspacesRoot)

    const service = WorkspaceService.withOptions({
      client: {} as DifflabClient,
      stateRoot,
      workspacesRoot,
    })

    // Act
    const targets = await service.discoverLocalTargets()

    // Assert
    const keys = targets.map((t) => `${t.workspaceKey}/${t.repoSlug}`).sort()
    expect(keys).toEqual([
      'DIFFLAB/github.com--difflab-io--difflab',
      'SIDE/github.com--skapoor8--mmdtoimg',
    ])
  })

  it('then ensureWorkspaceStoreMigrated flips workspaces -> projects into canonical workspaces/ with projects -> workspaces', async () => {
    // Arrange
    const projectsRoot = join(stateRoot, 'projects')
    const workspacesRoot = join(stateRoot, 'workspaces')
    await mkdir(join(projectsRoot, 'DIFFLAB', 'github.com--difflab-io--difflab'), {
      recursive: true,
    })
    await symlink('projects', workspacesRoot)

    const paths = {
      root: stateRoot,
      workspaces: workspacesRoot,
      legacyProjects: projectsRoot,
    } as DifflabPaths

    // Act
    const migrated = await ensureWorkspaceStoreMigrated(paths)

    // Assert
    expect(migrated).toBe(true)
    expect((await lstat(workspacesRoot)).isDirectory()).toBe(true)
    expect((await lstat(projectsRoot)).isSymbolicLink()).toBe(true)
    expect(await readlink(projectsRoot)).toBe('workspaces')
  })

  it('then ensureWorkspaceStoreMigrated leaves an unrelated workspaces symlink untouched', async () => {
    // Arrange
    const projectsRoot = join(stateRoot, 'projects')
    const externalDir = join(stateRoot, 'custom-dir')
    const workspacesRoot = join(stateRoot, 'workspaces')
    await mkdir(projectsRoot, { recursive: true })
    await mkdir(externalDir, { recursive: true })
    await symlink(externalDir, workspacesRoot)

    const paths = {
      root: stateRoot,
      workspaces: workspacesRoot,
      legacyProjects: projectsRoot,
    } as DifflabPaths

    // Act
    const migrated = await ensureWorkspaceStoreMigrated(paths)

    // Assert
    expect(migrated).toBe(false)
    expect((await lstat(workspacesRoot)).isSymbolicLink()).toBe(true)
    expect(await readlink(workspacesRoot)).toBe(externalDir)
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (stateRoot) {
    await rm(stateRoot, { recursive: true, force: true })
  }
})
