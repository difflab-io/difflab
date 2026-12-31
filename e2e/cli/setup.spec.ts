import { spawnSync } from 'node:child_process'
import { appendFile, chmod, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'bun:test'
import { HookArtifact } from 'difflab-templates'
import { lstatOrNull } from 'utils/fsx'

// Setup -----------------------------------------------------------------------
const CURRENT_DIR = dirname(fileURLToPath(import.meta.url))
const E2E_ROOT = resolve(CURRENT_DIR, '..')
const REPO_ROOT = resolve(E2E_ROOT, '..')
const OUTPUTS_ROOT = join(E2E_ROOT, 'outputs', 'cli', 'setup')
const RUNNER_SETUP_SNAPSHOT = join(E2E_ROOT, 'outputs', 'runner', 'setup-snapshot')
const CLI_ENTRYPOINT = join(REPO_ROOT, 'apps', 'difflab-cli', 'src', 'index.ts')

// Tests -----------------------------------------------------------------------
describe('given an unconfigured HOME and a restricted PATH missing gh, glab, and npx', () => {
  describe('when running bare difflab setup', () => {
    it('then it exits 0, lists missing prerequisites, templates, config, default flows, hooks, and detected tools, and leaves HOME/.difflab absent on disk', async () => {
      // Arrange
      const ctx = await createSetupTestContext('unconfigured-home-and-restricted-path')
      await ctx.stubTools({
        git: 'git version 2.45.0',
        bun: '1.4.2',
        tmux: 'tmux 3.4',
        codex: 'codex 0.1.0',
      })

      // Act
      const result = await ctx.runCli(['setup'])
      const cliLog = await readFile(ctx.cliLogPath, 'utf8')
      const storeStat = await lstatOrNull(join(ctx.difflabHome, '.difflab'))

      // Assert
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('[ok] git')
      expect(result.stdout).toContain('[ok] bun (1.4.2)')
      expect(result.stdout).toContain('[missing] npx')
      expect(result.stdout).toContain('[missing] gh or glab')
      expect(result.stdout).toContain('Mux Tools:')
      expect(result.stdout).toContain('[ok] tmux')
      expect(result.stdout).toContain('Coding Agents:')
      expect(result.stdout).toContain('[ok] codex')
      expect(result.stdout).toContain('Config:')
      expect(result.stdout).toContain('[missing]')
      expect(result.stdout).toContain('Default Flows:')
      expect(result.stdout).toContain('[missing] autospec')
      expect(result.stdout).toContain('[missing] autoreview')
      expect(result.stdout).toContain('[missing] autoaddress')
      expect(result.stdout).toContain('[missing] autoblame')
      expect(result.stdout).toContain('[missing] autofix')
      expect(result.stdout).toContain('[missing] on-request-worktree')
      expect(result.stdout).toContain('[missing] on-release-worktree')
      expect(result.stdout).toContain('[missing] on-remote-delegation')
      expect(result.stdout).toContain('[missing] on-batch-create')
      expect(result.stdout).toContain('[missing] on-batch-go')
      expect(result.stdout).toContain('[missing] on-batch-sync')
      expect(result.stdout).toContain('[optional] on-merge')
      expect(result.stdout).toContain('[optional] on-batch-complete')
      expect(result.stdout).toContain(
        'Agent note: ask the user whether you must install or configure missing items for them before running changes.',
      )
      expect(cliLog).toContain('$ difflab setup')
      expect(storeStat).toBeNull()
    })
  })
})

describe('given an isolated HOME with all prerequisites available', () => {
  describe('when running difflab setup --install --mux tmux --agent codex --flows --hooks', () => {
    it('then config.yaml, autoreview.md, autoaddress.md, and tmux+codex HOOK.md files are written, copied to e2e/outputs/runner/setup-snapshot/, and bare difflab setup reports ready', async () => {
      // Arrange
      const ctx = await createSetupTestContext('install-tmux-codex')
      await ctx.stubTools({
        git: 'git version 2.45.0',
        bun: '1.4.2',
        npx: '10.8.0',
        gh: 'gh version 2.60.0',
        tmux: 'tmux 3.4',
        codex: 'codex 0.1.0',
      })
      const storeRoot = join(ctx.difflabHome, '.difflab')

      // Act
      const installed = await ctx.runCli([
        'setup',
        '--install',
        '--mux',
        'tmux',
        '--agent',
        'codex',
        '--max-concurrency',
        '3',
        '--projects-dir',
        '~/Code',
        '--flows',
        '--hooks',
      ])
      const verified = await ctx.runCli(['setup'])

      // Copy generated snapshot to human-verifiable artifact dir
      await rm(RUNNER_SETUP_SNAPSHOT, { recursive: true, force: true })
      await mkdir(join(RUNNER_SETUP_SNAPSHOT, 'hooks'), { recursive: true })
      await cp(join(storeRoot, 'config.yaml'), join(RUNNER_SETUP_SNAPSHOT, 'config.yaml'))
      await cp(
        join(storeRoot, 'flows', 'autoreview.md'),
        join(RUNNER_SETUP_SNAPSHOT, 'autoreview.md'),
      )
      await cp(
        join(storeRoot, 'flows', 'autoaddress.md'),
        join(RUNNER_SETUP_SNAPSHOT, 'autoaddress.md'),
      )
      await cp(join(storeRoot, 'hooks'), join(RUNNER_SETUP_SNAPSHOT, 'hooks'), { recursive: true })

      // Assert
      expect(installed.exitCode).toBe(0)
      expect(verified.exitCode).toBe(0)
      expect(verified.stdout).toContain('Difflab machine setup is ready.')
      expect(verified.stdout).not.toContain('[missing]')
      expect(verified.stdout).not.toContain('Agent note:')

      const configYaml = await readFile(join(storeRoot, 'config.yaml'), 'utf8')
      expect(configYaml).toContain('mux: tmux')
      expect(configYaml).toContain('agent: codex')
      expect(configYaml).toContain('maxConcurrency: 3')
      expect(configYaml).toContain('projectsDir: ~/Code')

      const expectedPreferenceHooks = [
        'on-request-worktree',
        'on-release-worktree',
        'on-remote-delegation',
        'on-batch-create',
        'on-batch-go',
        'on-batch-sync',
      ] as const
      for (const hookName of expectedPreferenceHooks) {
        const hookContent = await readFile(join(storeRoot, 'hooks', hookName, 'HOOK.md'), 'utf8')
        const parsedHook = HookArtifact.parse({ slug: hookName, hookMd: hookContent })
        expect(parsedHook.isCanonical()).toBe(true)
        expect(parsedHook.isPreference()).toBe(true)
        expect(parsedHook.data.name).toBe(hookName)
      }

      const worktreeHook = await readFile(
        join(storeRoot, 'hooks', 'on-request-worktree', 'HOOK.md'),
        'utf8',
      )
      expect(worktreeHook).toContain('`tmux+codex`')
      expect(worktreeHook).toContain('tmux new-session -A -s difflab-flows')

      const batchCreateHook = await readFile(
        join(storeRoot, 'hooks', 'on-batch-create', 'HOOK.md'),
        'utf8',
      )
      expect(batchCreateHook).toContain("handler: 'linear'")
      expect(batchCreateHook).toContain('Linear MCP')

      const batchGoHook = await readFile(join(storeRoot, 'hooks', 'on-batch-go', 'HOOK.md'), 'utf8')
      expect(batchGoHook).toContain('default `3`')
      expect(batchGoHook).toContain('hooks invoke on-request-worktree')
      expect(batchGoHook).toContain('pull-request-description')
      expect(batchGoHook).toContain('difflab-batch sync')

      const batchSyncHook = await readFile(
        join(storeRoot, 'hooks', 'on-batch-sync', 'HOOK.md'),
        'utf8',
      )
      expect(batchSyncHook).toContain('`tmux+codex`')
      expect(batchSyncHook).toContain('worker-to-orchestrator')
      expect(batchSyncHook).toContain('orchestrator-to-workers')
      expect(batchSyncHook).toContain('refresh-evidence-and-pr')

      const autospec = await readFile(join(storeRoot, 'flows', 'autospec.md'), 'utf8')
      expect(autospec).toContain('# autospec')
      const autoreview = await readFile(join(storeRoot, 'flows', 'autoreview.md'), 'utf8')
      expect(autoreview).toContain('# autoreview')
      expect(autoreview).toContain('review new')
      const autoaddress = await readFile(join(storeRoot, 'flows', 'autoaddress.md'), 'utf8')
      expect(autoaddress).toContain('# autoaddress')
      expect(autoaddress).toContain('review address')
      const autoblame = await readFile(join(storeRoot, 'flows', 'autoblame.md'), 'utf8')
      expect(autoblame).toContain('# autoblame')
      const autofix = await readFile(join(storeRoot, 'flows', 'autofix.md'), 'utf8')
      expect(autofix).toContain('# autofix')
    })

    it('then re-running --install without --force leaves customized flows and hooks untouched, and --force overwrites them cleanly', async () => {
      // Arrange
      const ctx = await createSetupTestContext('install-non-overwrite-and-force')
      await ctx.stubTools({
        git: 'git version 2.45.0',
        bun: '1.4.2',
        npx: '10.8.0',
        gh: 'gh version 2.60.0',
      })
      const storeRoot = join(ctx.difflabHome, '.difflab')
      await ctx.runCli([
        'setup',
        '--install',
        '--mux',
        'herdr',
        '--agent',
        'agy',
        '--flows',
        '--hooks',
      ])

      const flowPath = join(storeRoot, 'flows', 'autoreview.md')
      const hookPath = join(storeRoot, 'hooks', 'on-request-worktree', 'HOOK.md')
      await writeFile(flowPath, '# custom autoreview\n', 'utf8')
      await writeFile(hookPath, '# custom hook\n', 'utf8')

      // Act 1: re-run without --force
      const second = await ctx.runCli([
        'setup',
        '--install',
        '--mux',
        'tmux',
        '--agent',
        'claude',
        '--flows',
        '--hooks',
      ])
      const flowAfterSafe = await readFile(flowPath, 'utf8')
      const hookAfterSafe = await readFile(hookPath, 'utf8')

      // Act 2: re-run with --force
      const forced = await ctx.runCli([
        'setup',
        '--install',
        '--mux',
        'tmux',
        '--agent',
        'claude',
        '--flows',
        '--hooks',
        '--force',
      ])
      const flowAfterForce = await readFile(flowPath, 'utf8')
      const hookAfterForce = await readFile(hookPath, 'utf8')

      // Assert
      expect(second.exitCode).toBe(0)
      expect(second.stdout).toContain('[skipped]')
      expect(flowAfterSafe).toBe('# custom autoreview\n')
      expect(hookAfterSafe).toBe('# custom hook\n')

      expect(forced.exitCode).toBe(0)
      expect(flowAfterForce).toContain('# autoreview')
      expect(hookAfterForce).toContain('`tmux+claude`')
    })
  })
})

// Helpers ---------------------------------------------------------------------
type SetupTestContext = {
  rootDir: string
  difflabHome: string
  cliLogPath: string
  stubTools: (versions: Record<string, string>) => Promise<void>
  runCli: (
    args: string[],
    envOverrides?: Record<string, string>,
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>
}

async function createSetupTestContext(slug: string): Promise<SetupTestContext> {
  const rootDir = join(OUTPUTS_ROOT, slug)
  const difflabHome = join(rootDir, 'difflab-home')
  const binDir = join(rootDir, 'bin')
  const cliLogPath = join(rootDir, 'cli.log')
  assertIsolatedHome(difflabHome)

  await rm(rootDir, { recursive: true, force: true })
  await mkdir(difflabHome, { recursive: true })
  await mkdir(binDir, { recursive: true })
  await writeFile(cliLogPath, '', 'utf8')

  return {
    rootDir,
    difflabHome,
    cliLogPath,
    async stubTools(versions) {
      for (const [name, output] of Object.entries(versions)) {
        await writeExecutable(join(binDir, name), `#!/bin/sh\necho "${output}"\n`)
      }
    },
    async runCli(args, envOverrides = {}) {
      const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: difflabHome, PATH: binDir }
      delete childEnv.DIFFLAB_HOME
      Object.assign(childEnv, envOverrides)
      const result = spawnSync(process.execPath, [CLI_ENTRYPOINT, ...args], {
        cwd: rootDir,
        env: childEnv,
        encoding: 'utf8',
        timeout: 15000,
      })
      const exitCode = result.status ?? 1
      const stdout = result.stdout ?? ''
      const stderr = result.stderr ?? ''
      await appendFile(
        cliLogPath,
        `$ difflab ${args.join(' ')}\nexitCode: ${exitCode}\n--- stdout ---\n${stdout}--- stderr ---\n${stderr}\n`,
        'utf8',
      )
      return { exitCode, stdout, stderr }
    },
  }
}

function assertIsolatedHome(targetHome: string): void {
  const normalizedTarget = resolve(targetHome)
  const realUserHome = resolve(homedir())
  if (
    normalizedTarget === realUserHome ||
    normalizedTarget.startsWith(`${join(realUserHome, '.difflab')}`) ||
    !normalizedTarget.startsWith(`${OUTPUTS_ROOT}/`)
  ) {
    throw new Error(`Refusing non-isolated test HOME: ${normalizedTarget}`)
  }
}

async function writeExecutable(path: string, contents: string): Promise<void> {
  await writeFile(path, contents, 'utf8')
  await chmod(path, 0o755)
}
