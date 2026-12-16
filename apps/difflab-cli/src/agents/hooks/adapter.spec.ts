import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { lstatOrNull } from 'utils/fsx'
import { HarnessHookService } from '../../services/harness-hooks.js'
import { SUPPORTED_HARNESSES, type SupportedHarness } from '../../services/metrics-hook.js'
import { getHarnessHookAdapter, listHarnessHookAdapters, SHIM_HEADER } from './index.js'

// Setup -----------------------------------------------------------------------
const tempHomes: string[] = []

// Tests -----------------------------------------------------------------------
describe('given all six native harness hook adapters', () => {
  it('when no config dir or binary exists, then detect returns false and install leaves disk untouched', async () => {
    // Arrange
    const home = await makeTempHome()
    const emptyEnv = { HOME: home, PATH: '' }
    const service = HarnessHookService.withOptions({ home, env: emptyEnv })

    // Act
    const inspected = await service.inspectAll()
    const installed = await service.installDetected()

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

  it('when a harness binary is present on PATH without a config dir, then detect returns true and install creates the native config', async () => {
    // Arrange
    const home = await makeTempHome()
    const binDir = join(home, 'bin')
    await mkdir(binDir, { recursive: true })
    const stubBin = join(binDir, 'codex')
    await writeFile(stubBin, '#!/bin/sh\necho "codex 1.0"\n', 'utf8')
    await chmod(stubBin, 0o755)
    const context = { home, env: { HOME: home, PATH: binDir } }
    const adapter = getHarnessHookAdapter('codex')

    // Act
    const detected = await adapter.detect(context)
    const before = await adapter.inspect(context)
    const installed = await adapter.install(context)
    const after = await adapter.inspect(context)

    // Assert
    expect(detected).toBe(true)
    expect(before.status).toBe('missing')
    expect(installed.status).toBe('installed')
    expect(after.status).toBe('installed')
    const raw = JSON.parse(await readFile(adapter.configPath(context), 'utf8'))
    expect(raw.hooks.Stop[0].hooks[0].command).toBe('difflab metrics hook --harness codex')
  })

  describe('when all six harnesses are detected with existing unrelated hooks and settings', () => {
    it('then install adds native Difflab hooks while preserving user config and stays idempotent on repeat', async () => {
      // Arrange
      const home = await makeTempHome()
      const env = { HOME: home, PATH: '' }
      await seedAllHarnessesWithExistingConfig(home)
      const service = HarnessHookService.withOptions({ home, env })

      // Act
      const first = await service.installDetected()
      const second = await service.installDetected()
      const inspected = await service.inspectAll()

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
      expect(agyJson['difflab-metrics'].Stop).toEqual([
        { type: 'command', command: 'difflab metrics hook --harness agy', timeout: 10 },
      ])

      const claudeJson = JSON.parse(await readFile(join(home, '.claude', 'settings.json'), 'utf8'))
      expect(claudeJson.theme).toBe('dark')
      expect(claudeJson.hooks.Stop).toHaveLength(2)
      expect(claudeJson.hooks.Stop[0].hooks[0].command).toBe('/usr/local/bin/user-notify.sh')
      expect(claudeJson.hooks.Stop[1].hooks[0].command).toBe(
        'difflab metrics hook --harness claude-code',
      )
      expect(claudeJson.hooks.SessionEnd).toHaveLength(1)
      expect(claudeJson.hooks.SessionEnd[0].hooks[0].command).toBe(
        'difflab metrics hook --harness claude-code',
      )

      const codexJson = JSON.parse(await readFile(join(home, '.codex', 'hooks.json'), 'utf8'))
      expect(codexJson.hooks.SessionStart).toHaveLength(1)
      expect(codexJson.hooks.Stop).toHaveLength(2)
      expect(codexJson.hooks.Stop[1].hooks[0].command).toBe('difflab metrics hook --harness codex')

      const cursorJson = JSON.parse(await readFile(join(home, '.cursor', 'hooks.json'), 'utf8'))
      expect(cursorJson.version).toBe(1)
      expect(cursorJson.hooks.beforeSubmitPrompt).toHaveLength(1)
      expect(cursorJson.hooks.stop).toHaveLength(2)
      expect(cursorJson.hooks.stop[1].command).toBe('difflab metrics hook --harness cursor')

      const opencodeShim = await readFile(
        join(home, '.config', 'opencode', 'plugins', 'difflab-metrics.js'),
        'utf8',
      )
      expect(opencodeShim).toContain(SHIM_HEADER)
      expect(opencodeShim).toContain('DifflabMetricsPlugin')

      const piShim = await readFile(
        join(home, '.pi', 'agent', 'extensions', 'difflab-metrics.js'),
        'utf8',
      )
      expect(piShim).toContain(SHIM_HEADER)
      expect(piShim).toContain("pi.on('agent_end'")
    })
  })

  it('when a legacy Claude hook or outdated shim exists, then inspect reports outdated and install upgrades cleanly', async () => {
    // Arrange
    const home = await makeTempHome()
    const env = { HOME: home, PATH: '' }
    await mkdir(join(home, '.claude'), { recursive: true })
    await writeFile(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: 'difflab metrics hook --harness claude' }] },
          ],
        },
      }),
      'utf8',
    )
    await mkdir(join(home, '.pi', 'agent', 'extensions'), { recursive: true })
    await writeFile(
      join(home, '.pi', 'agent', 'extensions', 'difflab-metrics.js'),
      '// difflab-metrics-hook: v0\nexport function reportDifflabUsage() {}\n',
      'utf8',
    )
    const context = { home, env }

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

  it('when target configs are malformed JSON, symlinked, or non-Difflab shims, then inspect returns invalid and install skips fail-open without overwriting', async () => {
    // Arrange
    const home = await makeTempHome()
    const env = { HOME: home, PATH: '' }

    // Malformed Claude JSON
    await mkdir(join(home, '.claude'), { recursive: true })
    const claudeFile = join(home, '.claude', 'settings.json')
    await writeFile(claudeFile, '{ broken json', 'utf8')

    // Symlinked Cursor hooks.json
    await mkdir(join(home, '.cursor'), { recursive: true })
    const externalFile = join(home, 'external-cursor.json')
    await writeFile(externalFile, '{}', 'utf8')
    await symlink(externalFile, join(home, '.cursor', 'hooks.json'))

    // Non-Difflab custom file at OpenCode shim path
    await mkdir(join(home, '.config', 'opencode', 'plugins'), { recursive: true })
    const customPlugin = join(home, '.config', 'opencode', 'plugins', 'difflab-metrics.js')
    await writeFile(customPlugin, '// custom user plugin\nexport default () => ({})\n', 'utf8')

    const service = HarnessHookService.withOptions({ home, env })

    // Act
    const inspected = await service.inspectAll(['claude-code', 'cursor', 'opencode'])
    const installed = await service.installDetected(['claude-code', 'cursor', 'opencode'])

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
    const ids: SupportedHarness[] = listHarnessHookAdapters().map((a) => a.id)
    expect(ids).toEqual([...SUPPORTED_HARNESSES])
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await Promise.all(tempHomes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// Helpers ---------------------------------------------------------------------
async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'difflab-hooks-adapter-'))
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
