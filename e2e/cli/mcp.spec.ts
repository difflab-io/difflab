import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createGitRepository } from '../common/fixtures.js'
import {
  buildCleanEnv,
  CLI_ENTRYPOINT,
  createE2EContext,
  type E2ETestContext,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null
let activeMcpClient: Client | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('cli', 'mcp', label)
  activeCtx = ctx
  return ctx
}

async function connectMcp(ctx: E2ETestContext) {
  const env = buildCleanEnv({
    DIFFLAB_HOME: ctx.difflabHome,
    DIFFLAB_MODE: 'local',
  }) as Record<string, string>

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI_ENTRYPOINT, 'mcp', 'serve'],
    stderr: 'pipe',
    env,
  })
  const client = new Client({ name: 'difflab-e2e', version: '0.1.0' })
  await client.connect(transport)
  activeMcpClient = client

  return {
    async listTools() {
      const response = await client.listTools()
      await ctx.appendCliLog(
        `=== MCP listTools ===\n${JSON.stringify(
          response.tools.map((tool) => tool.name),
          null,
          2,
        )}\n\n`,
      )
      return response
    },
    async callTool(name: string, args: Record<string, unknown>) {
      const response = await client.callTool({ name, arguments: args })
      await ctx.appendCliLog(
        `=== MCP callTool ${name} ===\nrequest: ${JSON.stringify(args)}\nresponse: ${JSON.stringify(response, null, 2)}\n\n`,
      )
      return response
    },
  }
}

// Tests -----------------------------------------------------------------------
describe('when running difflab mcp setup', () => {
  it('should write pi and cursor entries on the first run and report existing entries on the second run', async () => {
    // Arrange
    const ctx = await openContext('mcp-setup--idempotent-pi-and-cursor-registration')
    const userHome = join(ctx.workspaceDir, 'fake-user-home')
    await mkdir(userHome, { recursive: true })

    // Act
    const firstRun = await ctx.runCli(['mcp', 'setup', '--client', 'pi', '--client', 'cursor'], {
      env: { HOME: userHome },
    })
    const secondRun = await ctx.runCli(['mcp', 'setup', '--client', 'pi', '--client', 'cursor'], {
      env: { HOME: userHome },
    })

    // Assert
    expect(firstRun.exitCode).toBe(0)
    expect(firstRun.stdout).toContain('Added pi:')
    expect(firstRun.stdout).toContain('Added cursor:')
    expect(secondRun.exitCode).toBe(0)
    expect(secondRun.stdout).toContain('Already configured pi:')
    expect(secondRun.stdout).toContain('Already configured cursor:')

    const piConfig = JSON.parse(
      await readFile(join(userHome, '.config', 'mcp', 'mcp.json'), 'utf8'),
    )
    const cursorConfig = JSON.parse(await readFile(join(userHome, '.cursor', 'mcp.json'), 'utf8'))
    expect(piConfig.mcpServers.difflab).toEqual({
      command: 'npx',
      args: ['-y', '@difflab/difflab-cli', 'mcp', 'serve'],
    })
    expect(cursorConfig.mcpServers.difflab).toEqual(piConfig.mcpServers.difflab)
  })
})

describe('given a difflab mcp serve session on an uninitialized workspace', () => {
  it('listTools should expose flow_event, project_context, log_append, template_list, and scaffold tools', async () => {
    // Arrange
    const ctx = await openContext('mcp-uninitialized--list-tools')
    const mcp = await connectMcp(ctx)

    // Act
    const { tools } = await mcp.listTools()

    // Assert
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [
        'flow_event',
        'log_append',
        'project_context',
        'scaffold',
        'template_list',
        'workspace_context',
      ].sort(),
    )
  })

  it('project_context should return skill-directed errors for missing difflab.yaml, relative cwd, or missing global setup without creating local.sqlite', async () => {
    // Arrange
    const ctx = await openContext('mcp-uninitialized--project-context-returns-init-hint')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/difflab-io/uninitialized.git',
    })
    const mcp = await connectMcp(ctx)

    // Act
    const missingYaml = await mcp.callTool('project_context', { cwd: await realpath(repoDir) })
    const relativeCwd = await mcp.callTool('project_context', { cwd: 'relative/path' })
    await writeFile(join(repoDir, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: UNINIT\n')
    await symlink(join(ctx.workspaceDir, 'missing-store'), join(repoDir, '.difflab'))
    const missingGlobal = await mcp.callTool('project_context', { cwd: await realpath(repoDir) })

    // Assert
    expect(missingYaml.isError).toBe(true)
    expect(parseMcpJson(missingYaml).error).toContain('difflab-init')
    expect(relativeCwd.isError).toBe(true)
    expect(missingGlobal.isError).toBe(true)
    expect(parseMcpJson(missingGlobal).error).toContain('difflab-init')
  })

  it('template_list and scaffold should write valid files and reject duplicates or traversal paths', async () => {
    // Arrange
    const ctx = await openContext('mcp-uninitialized--template-list-and-scaffold')
    const mcp = await connectMcp(ctx)
    const cwd = await realpath(ctx.workspaceDir)

    // Act
    const listed = await mcp.callTool('template_list', {})
    const scaffolded = await mcp.callTool('scaffold', {
      name: 'spec-driven-plan',
      cwd,
      path: 'plans/demo',
      filename: 'PLAN.md',
    })
    const duplicate = await mcp.callTool('scaffold', {
      name: 'spec-driven-plan',
      cwd,
      path: 'plans/demo',
      filename: 'PLAN.md',
    })
    const traversal = await mcp.callTool('scaffold', {
      name: 'spec-driven-plan',
      cwd,
      path: '../outside',
      filename: 'escape.md',
    })

    // Assert
    expect(parseMcpJson<Array<{ name: string }>>(listed).map((item) => item.name)).toContain(
      'spec-driven-plan',
    )
    expect(scaffolded.isError).toBeUndefined()
    expect(await readFile(join(cwd, 'plans', 'demo', 'PLAN.md'), 'utf8')).toContain('## Intent')
    expect(duplicate.isError).toBe(true)
    expect(parseMcpJson(duplicate).error).toContain('already exists')
    expect(traversal.isError).toBe(true)
    expect(JSON.stringify(traversal)).toContain('traversal')
  })

  describe('when calling log_append over MCP stdio', () => {
    it('then an artifact directory and legacy trailing /logs.txt or /logs.jsonl normalize cleanly into UTC logs.jsonl', async () => {
      // Arrange
      const ctx = await openContext('mcp-uninitialized--log-append')
      const mcp = await connectMcp(ctx)
      const artifactDir = await realpath(ctx.workspaceDir)
      const logPath = join(artifactDir, 'logs.jsonl')

      // Act
      const validDirCall = await mcp.callTool('log_append', {
        path: artifactDir,
        message: 'Phase 3 MCP stdio verification complete',
        level: 'info',
        event: 'phase.completed',
        phase: 'phase-3',
      })
      const legacyNormalizedCall = await mcp.callTool('log_append', {
        path: join(artifactDir, 'logs.txt'),
        message: 'Legacy caller normalized to logs.jsonl',
        level: 'warn',
      })
      const explicitJsonlCall = await mcp.callTool('log_append', {
        path: logPath,
        message: 'Explicit jsonl caller preserved',
      })

      // Assert
      expect(validDirCall.isError).toBeUndefined()
      expect(legacyNormalizedCall.isError).toBeUndefined()
      expect(explicitJsonlCall.isError).toBeUndefined()
      expect(await Bun.file(join(artifactDir, 'logs.txt')).exists()).toBe(false)
      const lines = (await readFile(logPath, 'utf8')).trimEnd().split('\n')
      expect(lines).toHaveLength(3)
      const first = JSON.parse(lines[0] ?? '{}') as {
        ts: string
        msg: string
        level?: string
        event?: string
        phase?: string
      }
      expect(first.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      expect(first.msg).toBe('Phase 3 MCP stdio verification complete')
      expect(first.level).toBe('info')
      expect(first.event).toBe('phase.completed')
      expect(first.phase).toBe('phase-3')

      const second = JSON.parse(lines[1] ?? '{}') as { ts: string; msg: string; level?: string }
      expect(second.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      expect(second.msg).toBe('Legacy caller normalized to logs.jsonl')
      expect(second.level).toBe('warn')

      const third = JSON.parse(lines[2] ?? '{}') as { ts: string; msg: string }
      expect(third.msg).toBe('Explicit jsonl caller preserved')
    })

    it('then concurrent log_append calls preserve every JSONL line intact', async () => {
      // Arrange
      const ctx = await openContext('mcp-uninitialized--log-append-concurrent')
      const mcp = await connectMcp(ctx)
      const artifactDir = await realpath(ctx.workspaceDir)
      const logPath = join(artifactDir, 'logs.jsonl')

      // Act
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          mcp.callTool('log_append', {
            path: artifactDir,
            message: `Concurrent step ${index}`,
            level: 'info',
            phase: `step-${index}`,
          }),
        ),
      )

      // Assert
      for (const res of responses) expect(res.isError).toBeUndefined()
      const lines = (await readFile(logPath, 'utf8')).trimEnd().split('\n')
      expect(lines).toHaveLength(12)
      const parsed = lines.map((line) => JSON.parse(line) as { ts: string; msg: string })
      expect(new Set(parsed.map((item) => item.msg))).toEqual(
        new Set(Array.from({ length: 12 }, (_, index) => `Concurrent step ${index}`)),
      )
    })

    it('then unsafe paths, symlinks, non-directories, line separators, oversized messages, and bad metadata are rejected without writing', async () => {
      // Arrange
      const ctx = await openContext('mcp-uninitialized--log-append-safety')
      const mcp = await connectMcp(ctx)
      const root = await realpath(ctx.workspaceDir)
      const nestedDir = join(root, 'nested')
      const otherFile = join(root, 'other.txt')
      const dirNamedLog = join(root, 'dir-with-log-dir')
      await mkdir(nestedDir)
      await mkdir(join(dirNamedLog, 'logs.jsonl'), { recursive: true })
      await writeFile(otherFile, 'unrelated\n')
      await symlink(root, join(root, 'linked'))
      await symlink(join(nestedDir, 'outside.jsonl'), join(root, 'logs.jsonl'))

      // Act
      const rejections = await Promise.all([
        mcp.callTool('log_append', { path: 'plans/demo', message: 'relative' }),
        mcp.callTool('log_append', { path: `${root}/nested/..`, message: 'traversal' }),
        mcp.callTool('log_append', { path: join(root, 'linked'), message: 'symlinked dir' }),
        mcp.callTool('log_append', {
          path: join(root, 'linked', 'logs.jsonl'),
          message: 'symlinked ancestor',
        }),
        mcp.callTool('log_append', { path: root, message: 'symlinked logs.jsonl' }),
        mcp.callTool('log_append', { path: join(root, 'missing-dir'), message: 'missing dir' }),
        mcp.callTool('log_append', { path: otherFile, message: 'regular file not dir' }),
        mcp.callTool('log_append', { path: dirNamedLog, message: 'directory named logs.jsonl' }),
        mcp.callTool('log_append', { path: nestedDir, message: 'line one\nline two' }),
        mcp.callTool('log_append', { path: nestedDir, message: 'line one\u2028line two' }),
        mcp.callTool('log_append', { path: nestedDir, message: 'x'.repeat(2049) }),
        mcp.callTool('log_append', { path: nestedDir, message: 'ok', event: 'bad\nevent' }),
        mcp.callTool('log_append', { path: nestedDir, message: 'ok', phase: '   ' }),
      ])

      // Assert
      for (const res of rejections) expect(res.isError).toBe(true)
      expect(await Bun.file(join(nestedDir, 'logs.jsonl')).exists()).toBe(false)
      expect(await Bun.file(join(nestedDir, 'outside.jsonl')).exists()).toBe(false)
    })
  })
})

describe('given a difflab mcp serve session on an initialized repository', () => {
  it('project_context should read local.sqlite directly and return the project and canonical origin', async () => {
    // Arrange
    const ctx = await openContext('mcp-initialized--read-local-sqlite-on-project-context')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'git@github.com:difflab-io/mcp-demo.git',
    })
    await ctx.runCli([
      'project',
      'add',
      'MCPD',
      '--name',
      'MCP Demo Project',
      '--repo',
      'git@github.com:difflab-io/mcp-demo.git',
    ])
    await ctx.runCli(['init', 'MCPD'], { cwd: repoDir })
    const mcp = await connectMcp(ctx)

    // Act
    const wsResponse = await mcp.callTool('workspace_context', { cwd: await realpath(repoDir) })
    const legacyResponse = await mcp.callTool('project_context', { cwd: await realpath(repoDir) })

    // Assert
    expect(wsResponse.isError).toBeUndefined()
    expect(parseMcpJson(wsResponse)).toMatchObject({
      workspace: { id: 'MCPD', name: 'MCP Demo Project' },
      repository: {
        origin: 'https://github.com/difflab-io/mcp-demo',
        slug: 'github.com--difflab-io--mcp-demo',
        localPath: await realpath(repoDir),
      },
    })
    expect(legacyResponse.isError).toBeUndefined()
    expect(parseMcpJson(legacyResponse)).toMatchObject({
      project: { id: 'MCPD', name: 'MCP Demo Project' },
      repository: {
        origin: 'https://github.com/difflab-io/mcp-demo',
        slug: 'github.com--difflab-io--mcp-demo',
        localPath: await realpath(repoDir),
      },
    })
  })

  it('project_context should reject mismatched .difflab symlinks or unregistered project manifests without mutating links', async () => {
    // Arrange
    const ctx = await openContext('mcp-initialized--rejects-wrong-symlink-or-manifest')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/difflab-io/mcp-first.git',
    })
    await ctx.runCli([
      'project',
      'add',
      'FIR',
      '--name',
      'First',
      '--repo',
      'https://github.com/difflab-io/mcp-first.git',
    ])
    await ctx.runCli([
      'project',
      'add',
      'SEC',
      '--name',
      'Second',
      '--repo',
      'https://github.com/difflab-io/mcp-second.git',
    ])
    await ctx.runCli(['init', 'FIR'], { cwd: repoDir })
    const mcp = await connectMcp(ctx)

    // Act: wrong symlink
    await rm(join(repoDir, '.difflab'))
    await symlink(ctx.workspaceDir, join(repoDir, '.difflab'))
    const wrongLink = await mcp.callTool('project_context', { cwd: await realpath(repoDir) })

    // Act: manifest pointing to another workspace without registered origin
    const secStore = join(ctx.difflabHome, 'workspaces', 'SEC', 'github.com--difflab-io--mcp-first')
    await mkdir(secStore, { recursive: true })
    await rm(join(repoDir, '.difflab'))
    await symlink(secStore, join(repoDir, '.difflab'))
    await writeFile(join(repoDir, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: SEC\n')
    const unregistered = await mcp.callTool('project_context', { cwd: await realpath(repoDir) })

    // Assert
    expect(wrongLink.isError).toBe(true)
    expect(parseMcpJson(wrongLink).error).toContain('links elsewhere')
    expect(unregistered.isError).toBe(true)
    expect(parseMcpJson(unregistered).error).toContain('not registered')
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (activeMcpClient) {
    const client = activeMcpClient
    activeMcpClient = null
    await client.close()
  }
  if (activeCtx) {
    const current = activeCtx
    activeCtx = null
    await current.cleanup()
  }
})

// Helpers ---------------------------------------------------------------------
function parseMcpJson<T = Record<string, unknown>>(response: unknown): T {
  if (
    !response ||
    typeof response !== 'object' ||
    !('content' in response) ||
    !Array.isArray(response.content)
  ) {
    throw new Error('MCP response did not contain content items')
  }
  const textEntry = response.content.find(
    (item: unknown) =>
      item !== null && typeof item === 'object' && 'type' in item && item.type === 'text',
  ) as { text?: string } | undefined
  if (!textEntry?.text) {
    throw new Error('MCP response did not contain a text payload')
  }
  return JSON.parse(textEntry.text)
}
