import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { lstatOrNull } from 'utils/fsx'
import { SUPPORTED_HARNESSES, type HarnessId } from '../harness.js'
import {
  buildShimHeader,
  getHarnessHookAdapter,
  HarnessHookManager,
  listHarnessHookAdapters,
  type HarnessHookTarget,
} from './index.js'

// Setup -----------------------------------------------------------------------
const tempHomes: string[] = []

const TEST_TARGET: HarnessHookTarget = {
  id: 'agent-gateway-metrics',
  binary: 'agent-gw',
  binaryEnvVar: 'AGENT_GW_BIN',
  args: ['metrics', 'hook'],
  shimFilename: 'agent-gateway-metrics.js',
  shimMarkerPrefix: '// agent-gateway-hook:',
  shimVersion: 'v1',
}

// Tests -----------------------------------------------------------------------
describe('given all six native harness hook adapters in diffagent-agent-gateway', () => {
  it('when no config dir or binary exists, then detect returns false and install leaves disk untouched', async () => {
    // Arrange
    const home = await makeTempHome()
    const manager = HarnessHookManager.withOptions({
      target: TEST_TARGET,
      home,
      env: { HOME: home, PATH: '' },
    })

    // Act
    const inspected = await manager.inspectAll()
    const installed = await manager.installDetected()

    // Assert
    expect(inspected).toHaveLength(SUPPORTED_HARNESSES.length)
    for (const item of inspected) {
      expect(item.detected).toBe(false)
      expect(item.status).toBe('not_detected')
      expect(await lstatOrNull(item.file)).toBeNull()
    }
    for (const item of installed) {
      expect(item.detected).toBe(false)
      expect(item.status).toBe('not_detected')
      expect(await lstatOrNull(item.file)).toBeNull()
    }
  })

  it('when a harness binary is present on PATH without a config dir, then detect returns true and symlinked directories on PATH are ignored', async () => {
    // Arrange
    const home = await makeTempHome()
    const binDir = join(home, 'bin')
    const fakeDir = join(home, 'fake-dir')
    await mkdir(binDir, { recursive: true })
    await mkdir(fakeDir, { recursive: true })
    await symlink(fakeDir, join(binDir, 'cursor'))
    const stubBin = join(binDir, 'codex')
    await writeFile(stubBin, '#!/bin/sh\necho "codex 1.0"\n', 'utf8')
    await chmod(stubBin, 0o755)
    const context = { target: TEST_TARGET, home, env: { HOME: home, PATH: binDir } }

    // Act
    const codexDetected = await getHarnessHookAdapter('codex').detect(context)
    const cursorDetected = await getHarnessHookAdapter('cursor').detect(context)
    const installed = await getHarnessHookAdapter('codex').install(context)

    // Assert
    expect(codexDetected).toBe(true)
    expect(cursorDetected).toBe(false)
    expect(installed.status).toBe('installed')
    const raw = JSON.parse(
      await readFile(getHarnessHookAdapter('codex').configPath(context), 'utf8'),
    )
    expect(raw.hooks.Stop[0].hooks[0].command).toBe('agent-gw metrics hook --harness codex')
  })

  describe('when all six harnesses are detected with existing unrelated hooks and settings', () => {
    it('then install adds target-scoped native hooks while preserving user config and stays idempotent on repeat', async () => {
      // Arrange
      const home = await makeTempHome()
      await seedAllHarnessesWithExistingConfig(home)
      const manager = HarnessHookManager.withOptions({
        target: TEST_TARGET,
        home,
        env: { HOME: home, PATH: '' },
      })

      // Act
      const first = await manager.installDetected()
      const second = await manager.installDetected()
      const inspected = await manager.inspectAll()

      // Assert
      expect(first.map((r) => [r.harness, r.status])).toEqual([
        ['agy', 'installed'],
        ['claude-code', 'installed'],
        ['codex', 'installed'],
        ['cursor', 'installed'],
        ['opencode', 'installed'],
        ['pi', 'installed'],
      ])
      expect(second.map((r) => [r.harness, r.status])).toEqual([
        ['agy', 'existing'],
        ['claude-code', 'existing'],
        ['codex', 'existing'],
        ['cursor', 'existing'],
        ['opencode', 'existing'],
        ['pi', 'existing'],
      ])
      expect(inspected.every((r) => r.status === 'installed')).toBe(true)

      const agyJson = JSON.parse(
        await readFile(join(home, '.gemini', 'config', 'hooks.json'), 'utf8'),
      )
      expect(agyJson['user-lint'].PostToolUse).toHaveLength(1)
      expect(agyJson['agent-gateway-metrics'].Stop).toEqual([
        { type: 'command', command: 'agent-gw metrics hook --harness agy', timeout: 10 },
      ])

      const claudeJson = JSON.parse(await readFile(join(home, '.claude', 'settings.json'), 'utf8'))
      expect(claudeJson.theme).toBe('dark')
      expect(claudeJson.hooks.Stop).toHaveLength(2)
      expect(claudeJson.hooks.SessionEnd).toHaveLength(1)
      expect(claudeJson.hooks.SessionEnd[0].hooks[0].command).toBe(
        'agent-gw metrics hook --harness claude-code',
      )

      const opencodeShim = await readFile(
        join(home, '.config', 'opencode', 'plugins', TEST_TARGET.shimFilename),
        'utf8',
      )
      expect(opencodeShim).toContain(buildShimHeader(TEST_TARGET))
      expect(opencodeShim).toContain('AGENT_GW_BIN')

      const piShim = await readFile(
        join(home, '.pi', 'agent', 'extensions', TEST_TARGET.shimFilename),
        'utf8',
      )
      expect(piShim).toContain(buildShimHeader(TEST_TARGET))
      expect(piShim).toContain("pi.on('agent_end'")
    })
  })

  it('when a legacy Claude hook or outdated shim exists, then inspect reports outdated and install upgrades cleanly', async () => {
    // Arrange
    const home = await makeTempHome()
    await mkdir(join(home, '.claude'), { recursive: true })
    await writeFile(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: 'agent-gw metrics hook --harness claude' }] },
          ],
        },
      }),
      'utf8',
    )
    await mkdir(join(home, '.pi', 'agent', 'extensions'), { recursive: true })
    await writeFile(
      join(home, '.pi', 'agent', 'extensions', TEST_TARGET.shimFilename),
      `${TEST_TARGET.shimMarkerPrefix} v0\nexport function reportUsage() {}\n`,
      'utf8',
    )
    const context = { target: TEST_TARGET, home, env: { HOME: home, PATH: '' } }

    // Act
    const claudeBefore = await getHarnessHookAdapter('claude-code').inspect(context)
    const claudeUpdated = await getHarnessHookAdapter('claude-code').install(context)
    const piBefore = await getHarnessHookAdapter('pi').inspect(context)
    const piUpdated = await getHarnessHookAdapter('pi').install(context)

    // Assert
    expect(claudeBefore.status).toBe('outdated')
    expect(claudeUpdated.status).toBe('updated')
    expect((await getHarnessHookAdapter('claude-code').inspect(context)).status).toBe('installed')
    expect(piBefore.status).toBe('outdated')
    expect(piUpdated.status).toBe('updated')
    expect((await getHarnessHookAdapter('pi').inspect(context)).status).toBe('installed')
  })

  it('when target configs are malformed JSON, symlinked, or non-managed shims, then inspect returns invalid and install skips fail-open without overwriting', async () => {
    // Arrange
    const home = await makeTempHome()
    await mkdir(join(home, '.claude'), { recursive: true })
    const claudeFile = join(home, '.claude', 'settings.json')
    await writeFile(claudeFile, '{ broken json', 'utf8')

    await mkdir(join(home, '.cursor'), { recursive: true })
    const externalFile = join(home, 'external-cursor.json')
    await writeFile(externalFile, '{}', 'utf8')
    await symlink(externalFile, join(home, '.cursor', 'hooks.json'))

    await mkdir(join(home, '.config', 'opencode', 'plugins'), { recursive: true })
    const customPlugin = join(home, '.config', 'opencode', 'plugins', TEST_TARGET.shimFilename)
    await writeFile(customPlugin, '// custom user plugin\nexport default () => ({})\n', 'utf8')

    const manager = HarnessHookManager.withOptions({
      target: TEST_TARGET,
      home,
      env: { HOME: home, PATH: '' },
    })

    // Act
    const inspected = await manager.inspectAll(['claude-code', 'cursor', 'opencode'])
    const installed = await manager.installDetected(['claude-code', 'cursor', 'opencode'])

    // Assert
    expect(inspected.map((r) => [r.harness, r.status])).toEqual([
      ['claude-code', 'invalid'],
      ['cursor', 'invalid'],
      ['opencode', 'invalid'],
    ])
    expect(installed.map((r) => [r.harness, r.status])).toEqual([
      ['claude-code', 'skipped_invalid'],
      ['cursor', 'skipped_invalid'],
      ['opencode', 'skipped_invalid'],
    ])
    expect(await readFile(claudeFile, 'utf8')).toBe('{ broken json')
    expect(await readFile(customPlugin, 'utf8')).toBe(
      '// custom user plugin\nexport default () => ({})\n',
    )
  })

  it('when listing all adapters, then every canonical harness has a matching adapter id', () => {
    const ids: HarnessId[] = listHarnessHookAdapters().map((a) => a.id)
    expect(ids).toEqual([...SUPPORTED_HARNESSES])
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await Promise.all(tempHomes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// Helpers ---------------------------------------------------------------------
async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'diffagent-gateway-hooks-'))
  tempHomes.push(dir)
  return dir
}

async function seedAllHarnessesWithExistingConfig(home: string): Promise<void> {
  await mkdir(join(home, '.gemini', 'config'), { recursive: true })
  await writeFile(
    join(home, '.gemini', 'config', 'hooks.json'),
    JSON.stringify({
      'user-lint': {
        PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'echo ok' }] }],
      },
    }),
    'utf8',
  )

  await mkdir(join(home, '.claude'), { recursive: true })
  await writeFile(
    join(home, '.claude', 'settings.json'),
    JSON.stringify({
      theme: 'dark',
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/user-notify.sh' }] }],
      },
    }),
    'utf8',
  )

  await mkdir(join(home, '.codex'), { recursive: true })
  await writeFile(
    join(home, '.codex', 'hooks.json'),
    JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: '/usr/local/bin/codex-start.sh' }] }],
        Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/codex-stop.sh' }] }],
      },
    }),
    'utf8',
  )

  await mkdir(join(home, '.cursor'), { recursive: true })
  await writeFile(
    join(home, '.cursor', 'hooks.json'),
    JSON.stringify({
      version: 1,
      hooks: {
        beforeSubmitPrompt: [{ command: '/usr/local/bin/cursor-start.sh' }],
        stop: [{ command: '/usr/local/bin/cursor-stop.sh' }],
      },
    }),
    'utf8',
  )

  await mkdir(join(home, '.config', 'opencode'), { recursive: true })
  await mkdir(join(home, '.pi', 'agent'), { recursive: true })
}
