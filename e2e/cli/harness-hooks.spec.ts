import { spawnSync } from 'node:child_process'
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'
import { createGitRepository } from '../common/fixtures.js'
import { CLI_ENTRYPOINT, createE2EContext, type E2ETestContext } from '../common/test-harness.js'
import {
  createOpenCodeReplay,
  createPiReplay,
  createShellHarnessReplays,
  MALFORMED_HOOK_PAYLOADS,
  REPLAY_HARNESSES,
  type ExpectedModelUsageRow,
  type ReplayHarness,
} from './fixtures/harness-replays.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('cli', 'harness-hooks', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given an isolated workstation with no detected coding harnesses', () => {
  it('when running difflab init and difflab doctor --fix, then zero harness configs are created and both exit 0', async () => {
    // Arrange
    const ctx = await openContext('no-detected-harnesses')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/acme/no-harnesses.git',
    })
    const restrictedBin = await createGitOnlyBinDir(ctx.rootDir)
    const restrictedEnv = { PATH: restrictedBin }

    await ctx.runCli(
      [
        'project',
        'add',
        'NONE',
        '--name',
        'No Harness Workspace',
        '--repo',
        'https://github.com/acme/no-harnesses.git',
      ],
      { env: restrictedEnv },
    )

    // Act
    const initRes = await ctx.runCli(['init', 'NONE'], { cwd: repoDir, env: restrictedEnv })
    const doctorRes = await ctx.runCli(['doctor', '--fix', '--json'], {
      cwd: repoDir,
      env: restrictedEnv,
    })

    // Assert
    expect(initRes.exitCode).toBe(0)
    expect(doctorRes.exitCode).toBe(0)
    const report = JSON.parse(doctorRes.stdout) as {
      harnessHooks: Array<{ harness: string; detected: boolean; status: string; file: string }>
    }
    expect(report.harnessHooks).toHaveLength(REPLAY_HARNESSES.length)
    for (const entry of report.harnessHooks) {
      expect(entry.detected).toBe(false)
      expect(entry.status).toBe('not_detected')
      expect(await lstatOrNull(entry.file)).toBeNull()
    }
  })
})

describe('given all six detected harnesses with existing user hooks and one corrupt config', () => {
  it('when running difflab init, then valid harnesses receive native hooks idempotently while the corrupt config fails open without aborting init', async () => {
    // Arrange
    const ctx = await openContext('init-fail-open-and-idempotent')
    const repoDir = await createGitRepository(ctx.workspaceDir, {
      subpath: 'repo',
      originUrl: 'https://github.com/acme/hooks-init.git',
    })
    const restrictedBin = await createGitOnlyBinDir(ctx.rootDir)
    await seedAllSixHarnessDirs(ctx.userHome)

    // Preserve an existing user hook in Claude Code and corrupt Cursor's hooks.json.
    await writeFile(
      join(ctx.userHome, '.claude', 'settings.json'),
      JSON.stringify({
        theme: 'dark',
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/user-stop.sh' }] }],
        },
      }),
      'utf8',
    )
    const corruptCursorFile = join(ctx.userHome, '.cursor', 'hooks.json')
    await writeFile(corruptCursorFile, '{ invalid json', 'utf8')

    await ctx.runCli(
      [
        'project',
        'add',
        'HOOKS',
        '--name',
        'Hooks Workspace',
        '--repo',
        'https://github.com/acme/hooks-init.git',
      ],
      { env: { PATH: restrictedBin } },
    )

    // Act
    const firstInit = await ctx.runCli(['init', 'HOOKS'], {
      cwd: repoDir,
      env: { PATH: restrictedBin },
    })
    const secondInit = await ctx.runCli(['init', 'HOOKS'], {
      cwd: repoDir,
      env: { PATH: restrictedBin },
    })

    // Assert
    expect(firstInit.exitCode).toBe(0)
    expect(secondInit.exitCode).toBe(0)
    expect(firstInit.stdout).toContain('Installed agy usage hook:')
    expect(firstInit.stdout).toContain('Installed claude-code usage hook:')
    expect(firstInit.stdout).toContain('Installed codex usage hook:')
    expect(firstInit.stdout).toContain('Installed opencode usage hook:')
    expect(firstInit.stdout).toContain('Installed pi usage hook:')
    expect(firstInit.stdout).toContain('Warning: skipped cursor usage hook')

    // Second run is strictly idempotent (no duplicate install lines or duplicate entries).
    expect(secondInit.stdout).not.toContain('Installed claude-code usage hook:')
    const claudeCfg = JSON.parse(
      await readFile(join(ctx.userHome, '.claude', 'settings.json'), 'utf8'),
    )
    expect(claudeCfg.theme).toBe('dark')
    expect(claudeCfg.hooks.Stop).toHaveLength(2)
    expect(claudeCfg.hooks.SessionEnd).toHaveLength(1)
    expect(await readFile(corruptCursorFile, 'utf8')).toBe('{ invalid json')
  })

  it('when running difflab doctor and difflab doctor --fix, then missing and outdated hooks install and re-inspection reports all ok', async () => {
    // Arrange
    const ctx = await openContext('doctor-inspect-and-fix')
    const emptyBin = join(ctx.rootDir, 'empty-bin')
    await mkdir(emptyBin, { recursive: true })
    await seedAllSixHarnessDirs(ctx.userHome)

    // Seed a legacy `--harness claude` hook to verify upgrade path.
    await writeFile(
      join(ctx.userHome, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: 'difflab metrics hook --harness claude' }] },
          ],
        },
      }),
      'utf8',
    )

    // Act
    const before = await ctx.runCli(['doctor', '--json'], { env: { PATH: emptyBin } })
    const fixed = await ctx.runCli(['doctor', '--fix', '--json'], { env: { PATH: emptyBin } })
    const fixedAgain = await ctx.runCli(['doctor', '--fix', '--json'], { env: { PATH: emptyBin } })
    const textReport = await ctx.runCli(['doctor'], { env: { PATH: emptyBin } })

    // Assert
    expect(before.exitCode).toBe(0)
    expect(fixed.exitCode).toBe(0)
    expect(fixedAgain.exitCode).toBe(0)
    expect(textReport.exitCode).toBe(0)

    const beforeJson = JSON.parse(before.stdout) as {
      harnessHooks: Array<{ harness: string; status: string }>
    }
    expect(beforeJson.harnessHooks.find((h) => h.harness === 'claude-code')?.status).toBe(
      'outdated',
    )
    expect(beforeJson.harnessHooks.find((h) => h.harness === 'codex')?.status).toBe('missing')

    const fixedJson = JSON.parse(fixed.stdout) as {
      repairs: Array<{ harness: string; status: string }>
      harnessHooks: Array<{ harness: string; status: string }>
    }
    expect(fixedJson.repairs.find((h) => h.harness === 'claude-code')?.status).toBe('updated')
    expect(fixedJson.harnessHooks.every((h) => h.status === 'installed')).toBe(true)

    const againJson = JSON.parse(fixedAgain.stdout) as {
      repairs: Array<{ harness: string; status: string }>
    }
    expect(againJson.repairs.every((h) => h.status === 'existing')).toBe(true)

    for (const harness of REPLAY_HARNESSES) {
      expect(textReport.stdout).toContain(`[ok] ${harness} (`)
    }
  })
})

describe('given installed native hooks and shims with active local flow runs (converged state)', () => {
  let ctx: E2ETestContext
  let binDir = ''
  let difflabBin = ''
  let shellReplays: Awaited<ReturnType<typeof createShellHarnessReplays>>
  const snapshotByHarness: Record<string, unknown> = {}

  beforeAll(async () => {
    ctx = await createE2EContext('cli', 'harness-hooks', 'six-harness-deterministic-replays')
    binDir = join(ctx.rootDir, 'bin')
    await mkdir(binDir, { recursive: true })
    difflabBin = await writeDifflabWrapper(binDir)
    await seedAllSixHarnessDirs(ctx.userHome)

    // Install all 6 native hooks via the real `difflab doctor --fix` CLI command.
    const doctorFix = await ctx.runCli(['doctor', '--fix'], {
      env: { PATH: `${binDir}:${process.env.PATH ?? ''}` },
    })
    expect(doctorFix.exitCode).toBe(0)

    shellReplays = await createShellHarnessReplays(join(ctx.rootDir, 'replays'), ctx.workspaceDir)
  })

  for (const harness of ['agy', 'claude-code', 'codex', 'cursor'] as const) {
    it(`when replaying recorded ${harness} hook payload through its installed native config command, then per-model flow_run_model_usage and flow_runs totals persist in local.sqlite`, async () => {
      // Arrange
      const flowRunId = await seedFlowRun(ctx.difflabHome, `autospec-${harness}`)
      const installedCommand = await readInstalledShellCommand(ctx.userHome, harness)
      const replay = shellReplays[harness]

      // Act: execute the exact shell command written into the harness's native config file.
      const execResult = runInstalledHookCommand(installedCommand, replay.stdinPayload, {
        binDir,
        difflabHome: ctx.difflabHome,
        userHome: ctx.userHome,
      })

      // Assert
      expect(execResult.exitCode).toBe(0)
      const verified = await assertSqliteUsageMatches(
        ctx.difflabHome,
        flowRunId,
        replay.expectedRows,
      )
      snapshotByHarness[harness] = {
        installedCommand,
        transcriptPath: replay.transcriptPath,
        ...verified,
      }
    })
  }

  it('when replaying recorded OpenCode message.updated and session.idle events through its installed local plugin shim, then per-model flow_run_model_usage and flow_runs totals persist in local.sqlite', async () => {
    // Arrange
    const flowRunId = await seedFlowRun(ctx.difflabHome, 'autospec-opencode')
    const pluginPath = join(ctx.userHome, '.config', 'opencode', 'plugins', 'difflab-metrics.js')
    const replay = createOpenCodeReplay()

    // Act: import and drive the actual installed OpenCode ESM plugin file on disk.
    await withHookProcessEnv(
      { difflabBin, difflabHome: ctx.difflabHome, userHome: ctx.userHome },
      async () => {
        const mod = (await import(`${pathToFileURL(pluginPath).href}?t=${Date.now()}`)) as {
          DifflabMetricsPlugin: () => Promise<{
            event: (input: {
              event: { type: string; properties: Record<string, unknown> }
            }) => Promise<void>
          }>
        }
        const plugin = await mod.DifflabMetricsPlugin()
        for (const event of replay.events) {
          await plugin.event({ event })
        }
      },
    )

    // Assert
    const verified = await assertSqliteUsageMatches(ctx.difflabHome, flowRunId, replay.expectedRows)
    snapshotByHarness.opencode = { pluginPath, ...verified }
  })

  it('when replaying recorded Pi agent_end messages through its installed local extension shim, then per-model flow_run_model_usage and flow_runs totals persist in local.sqlite', async () => {
    // Arrange
    const flowRunId = await seedFlowRun(ctx.difflabHome, 'autospec-pi')
    const extensionPath = join(ctx.userHome, '.pi', 'agent', 'extensions', 'difflab-metrics.js')
    const replay = createPiReplay()

    // Act: import and drive the actual installed Pi ESM extension file on disk.
    await withHookProcessEnv(
      { difflabBin, difflabHome: ctx.difflabHome, userHome: ctx.userHome },
      async () => {
        const mod = (await import(`${pathToFileURL(extensionPath).href}?t=${Date.now()}`)) as {
          default: (pi: {
            on: (name: string, fn: (event: Record<string, unknown>, ctx?: unknown) => void) => void
          }) => void
        }
        const handlers = new Map<string, (event: Record<string, unknown>, ctx?: unknown) => void>()
        mod.default({
          on: (name, fn) => {
            handlers.set(name, fn)
          },
        })
        const onAgentEnd = handlers.get('agent_end')
        expect(onAgentEnd).toBeDefined()
        onAgentEnd!(replay.agentEndEvent, {})
      },
    )

    // Assert
    const verified = await assertSqliteUsageMatches(ctx.difflabHome, flowRunId, replay.expectedRows)
    snapshotByHarness.pi = { extensionPath, ...verified }
  })

  it('when replaying empty, malformed, and missing-transcript payloads across all six harnesses, then every hook exits 0 and leaves local.sqlite intact', async () => {
    // Arrange
    const flowRunId = await seedFlowRun(ctx.difflabHome, 'autospec-fail-open')

    // Act & Assert
    for (const harness of REPLAY_HARNESSES) {
      for (const bad of MALFORMED_HOOK_PAYLOADS) {
        const res = await ctx.runCli(
          ['metrics', 'hook', '--harness', harness, '--flow-run-id', flowRunId],
          {
            stdin: bad.stdin,
            label: `difflab-fail-open-${harness}-${bad.label}`,
          },
        )
        expect(res.exitCode).toBe(0)
      }
    }

    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    try {
      const run = await db.metrics.getFlowRunById('local', flowRunId)
      const rows = await db.sqliteMetrics!.listModelUsageForRuns([flowRunId])
      expect(rows).toEqual([])
      expect(run?.tokensInput).toBeNull()
      expect(run?.tokensOutput).toBeNull()
      expect(run?.costUsdMicros).toBeNull()
    } finally {
      await db.close()
    }
  })

  afterAll(async () => {
    if (ctx) {
      await writeFile(
        join(ctx.rootDir, 'sqlite-usage-snapshot.json'),
        `${JSON.stringify(snapshotByHarness, null, 2)}\n`,
        'utf8',
      )
      await ctx.cleanup()
    }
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

// Helpers ---------------------------------------------------------------------
async function createGitOnlyBinDir(rootDir: string): Promise<string> {
  const binDir = join(rootDir, 'git-only-bin')
  await mkdir(binDir, { recursive: true })
  const gitPath = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  if (!gitPath) {
    throw new Error('git executable not found on PATH')
  }
  await symlink(gitPath, join(binDir, 'git'))
  return binDir
}

async function seedAllSixHarnessDirs(userHome: string): Promise<void> {
  await mkdir(join(userHome, '.gemini', 'antigravity-cli'), { recursive: true })
  await mkdir(join(userHome, '.claude'), { recursive: true })
  await mkdir(join(userHome, '.codex'), { recursive: true })
  await mkdir(join(userHome, '.cursor'), { recursive: true })
  await mkdir(join(userHome, '.config', 'opencode'), { recursive: true })
  await mkdir(join(userHome, '.pi', 'agent'), { recursive: true })
}

async function writeDifflabWrapper(binDir: string): Promise<string> {
  const wrapperPath = join(binDir, 'difflab')
  const script = `#!/bin/sh\nexec "${process.execPath}" "${CLI_ENTRYPOINT}" "$@"\n`
  await writeFile(wrapperPath, script, 'utf8')
  await chmod(wrapperPath, 0o755)
  return wrapperPath
}

async function seedFlowRun(difflabHome: string, flowName: string): Promise<string> {
  const db = await DifflabDb.open({ mode: 'local', stateDir: difflabHome })
  try {
    const started = await db.sqliteMetrics!.startFlowRun({
      workspaceKey: 'DIFFLAB',
      repoSlug: 'github.com--difflab-io--difflab',
      flowName,
      startedAt: new Date().toISOString(),
    })
    return started.flowRunId
  } finally {
    await db.close()
  }
}

async function readInstalledShellCommand(
  userHome: string,
  harness: 'agy' | 'claude-code' | 'codex' | 'cursor',
): Promise<string> {
  if (harness === 'agy') {
    const json = JSON.parse(
      await readFile(join(userHome, '.gemini', 'config', 'hooks.json'), 'utf8'),
    )
    return String(json['difflab-metrics'].Stop[0].command)
  }
  if (harness === 'claude-code') {
    const json = JSON.parse(await readFile(join(userHome, '.claude', 'settings.json'), 'utf8'))
    const stopCmd = String(json.hooks.Stop[0].hooks[0].command)
    const endCmd = String(json.hooks.SessionEnd[0].hooks[0].command)
    expect(stopCmd).toBe(endCmd)
    return stopCmd
  }
  if (harness === 'codex') {
    const json = JSON.parse(await readFile(join(userHome, '.codex', 'hooks.json'), 'utf8'))
    return String(json.hooks.Stop[0].hooks[0].command)
  }
  const json = JSON.parse(await readFile(join(userHome, '.cursor', 'hooks.json'), 'utf8'))
  return String(json.hooks.stop[0].command)
}

function runInstalledHookCommand(
  command: string,
  stdinText: string,
  opts: { binDir: string; difflabHome: string; userHome: string },
): { exitCode: number; stdout: string; stderr: string } {
  const res = spawnSync('/bin/sh', ['-c', command], {
    input: stdinText,
    encoding: 'utf8',
    timeout: 15_000,
    env: {
      ...process.env,
      HOME: opts.userHome,
      XDG_CONFIG_HOME: join(opts.userHome, '.config'),
      DIFFLAB_HOME: opts.difflabHome,
      DIFFLAB_MODE: 'local',
      PATH: `${opts.binDir}:${process.env.PATH ?? ''}`,
    },
  })
  return {
    exitCode: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  }
}

async function withHookProcessEnv(
  opts: { difflabBin: string; difflabHome: string; userHome: string },
  fn: () => Promise<void>,
): Promise<void> {
  const prev = {
    DIFFLAB_BIN: process.env.DIFFLAB_BIN,
    DIFFLAB_HOME: process.env.DIFFLAB_HOME,
    DIFFLAB_MODE: process.env.DIFFLAB_MODE,
    HOME: process.env.HOME,
  }
  process.env.DIFFLAB_BIN = opts.difflabBin
  process.env.DIFFLAB_HOME = opts.difflabHome
  process.env.DIFFLAB_MODE = 'local'
  process.env.HOME = opts.userHome
  try {
    await fn()
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

async function assertSqliteUsageMatches(
  difflabHome: string,
  flowRunId: string,
  expectedRows: readonly ExpectedModelUsageRow[],
) {
  const db = await DifflabDb.open({ mode: 'local', stateDir: difflabHome })
  try {
    const run = await db.metrics.getFlowRunById('local', flowRunId)
    const rows = await db.sqliteMetrics!.listModelUsageForRuns([flowRunId])

    expect(run).not.toBeNull()
    expect(rows).toHaveLength(expectedRows.length)

    let totalIn = 0
    let totalOut = 0
    let totalCached = 0
    let totalCost = 0

    for (const expected of expectedRows) {
      const actual = rows.find((r) => r.harness === expected.harness && r.model === expected.model)
      expect(actual).toBeDefined()
      expect(actual!.tokensInput).toBe(expected.tokensInput)
      expect(actual!.tokensOutput).toBe(expected.tokensOutput)
      expect(actual!.tokensCached).toBe(expected.tokensCached)
      expect(actual!.calls).toBe(expected.calls)
      if (expected.exactCostUsdMicros !== undefined) {
        expect(actual!.costUsdMicros).toBe(expected.exactCostUsdMicros)
      } else {
        expect(actual!.costUsdMicros).toBeGreaterThan(0)
      }
      totalIn += actual!.tokensInput
      totalOut += actual!.tokensOutput
      totalCached += actual!.tokensCached
      totalCost += actual!.costUsdMicros
    }

    expect(run!.tokensInput).toBe(totalIn)
    expect(run!.tokensOutput).toBe(totalOut)
    expect(run!.tokensCached).toBe(totalCached)
    expect(run!.costUsdMicros).toBe(totalCost)

    return {
      flowRunId,
      totals: {
        tokensInput: run!.tokensInput,
        tokensOutput: run!.tokensOutput,
        tokensCached: run!.tokensCached,
        costUsdMicros: run!.costUsdMicros,
      },
      modelUsage: rows.map((r) => ({
        harness: r.harness as ReplayHarness,
        model: r.model,
        tokensInput: r.tokensInput,
        tokensOutput: r.tokensOutput,
        tokensCached: r.tokensCached,
        costUsdMicros: r.costUsdMicros,
        calls: r.calls,
      })),
    }
  } finally {
    await db.close()
  }
}
