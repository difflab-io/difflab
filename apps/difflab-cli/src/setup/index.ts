import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  defaultUserConfig,
  readUserConfig,
  resolveDifflabPaths,
  userConfigPath,
  writeUserConfig,
  type CodingHarnessKind,
  type UserConfig,
} from 'difflab-config'
import type { MuxBackend } from 'difflab-db'
import { BUNDLED_DEFAULT_FLOWS, DEFAULT_FLOW_NAMES } from 'difflab-templates/flows'
import { TemplateService } from 'difflab-templates/service'
import { lstatOrNull } from 'utils/fsx'
import { probeCommandVersion } from 'utils/processx'
import { HarnessHookService } from '../services/harness-hooks.js'
import {
  renderBatchCreateHook,
  renderBatchGoHook,
  renderBatchSyncHook,
  renderReleaseWorktreeHook,
  renderRemoteDelegationHook,
  renderWorktreeHook,
} from './defaults.js'

// Constants -------------------------------------------------------------------
const MIN_BUN_VERSION = [1, 4, 2] as const
const PREFERENCE_HOOKS = [
  'on-request-worktree',
  'on-release-worktree',
  'on-remote-delegation',
  'on-batch-create',
  'on-batch-go',
  'on-batch-sync',
] as const
const OPTIONAL_HOOKS = ['on-merge', 'on-batch-complete'] as const
const SUPPORTED_MUX_BINARIES = ['herdr', 'tmux'] as const
const SUPPORTED_AGENT_BINARIES = [
  ['agy', 'agy'],
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['opencode', 'opencode'],
  ['pi', 'pi'],
  ['cursor', 'cursor-agent'],
] as const

// Types -----------------------------------------------------------------------
/** Options for running the non-mutating `difflab setup` report. */
export type SetupReportOptions = {
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly templateService?: TemplateService
}

/** Options for mutating `difflab setup --install`. */
export type SetupInstallOptions = SetupReportOptions & {
  readonly mux?: MuxBackend
  readonly agent?: CodingHarnessKind
  readonly maxConcurrency?: number
  readonly projectsDir?: string
  readonly flows?: boolean
  readonly hooks?: boolean
  readonly force?: boolean
}

/** Summary returned by `runSetupInstall`. */
export type SetupInstallResult = {
  readonly configPath: string
  readonly written: string[]
  readonly skipped: string[]
}

// API -------------------------------------------------------------------------
/** Print a non-mutating machine readiness report for humans and coding agents. */
export async function runSetupReport(
  write: (message: string) => void,
  options: SetupReportOptions = {},
): Promise<void> {
  const env = options.env ?? process.env
  const paths = resolveDifflabPaths(options.home, env)
  const root = paths.root
  let hasMissing = false

  write('Prerequisites:')
  if (probeCommandVersion('git', env)) {
    write('  [ok] git')
  } else {
    hasMissing = true
    write('  [missing] git (install Git and add it to PATH)')
  }

  const bunStatus = checkBun(env)
  if (bunStatus.ok) {
    write(`  [ok] bun (${bunStatus.version})`)
  } else {
    hasMissing = true
    write(`  [missing] ${bunStatus.detail}`)
  }

  if (probeCommandVersion('npx', env)) {
    write('  [ok] npx')
  } else {
    hasMissing = true
    write('  [missing] npx (install Node.js with npx and add it to PATH)')
  }

  const forges = (['gh', 'glab'] as const).filter((tool) => Boolean(probeCommandVersion(tool, env)))
  if (forges.length > 0) {
    write(`  [ok] ${forges.join(', ')}`)
  } else {
    hasMissing = true
    write('  [missing] gh or glab (install gh or glab for remote PR and dispatch workflows)')
  }

  const detectedMux = SUPPORTED_MUX_BINARIES.filter((tool) =>
    Boolean(probeCommandVersion(tool, env)),
  )
  write('Mux Tools:')
  if (detectedMux.length > 0) {
    write(`  [ok] ${detectedMux.join(', ')}`)
  } else {
    write('  [optional] none detected (install herdr or tmux for dedicated difflab-flows sessions)')
  }

  const detectedAgents = SUPPORTED_AGENT_BINARIES.filter(([, bin]) =>
    Boolean(probeCommandVersion(bin, env)),
  ).map(([name]) => name)
  write('Coding Agents:')
  if (detectedAgents.length > 0) {
    write(`  [ok] ${detectedAgents.join(', ')}`)
  } else {
    write('  [optional] none detected (install agy, claude, codex, opencode, pi, or cursor-agent)')
  }

  write('Config:')
  const cfgPath = userConfigPath(root)
  const cfgStat = await lstatOrNull(cfgPath)
  if (cfgStat?.isFile()) {
    write(`  [ok] ${cfgPath}`)
  } else {
    hasMissing = true
    write(`  [missing] ${cfgPath} (run \`difflab setup --install\` to create config.yaml)`)
  }

  write('Templates:')
  const templateService = options.templateService ?? new TemplateService({ home: options.home })
  const templates = await templateService.inspectTemplates()
  if (templates.missing.length === 0 && templates.outdated.length === 0) {
    write(`  [ok] ${templates.directory} (${templates.total} up to date)`)
  } else {
    hasMissing = true
    if (templates.missing.length > 0) {
      write(
        `  [missing] ${templates.directory} (${templates.missing.length} missing; run \`difflab templates list\` to unpack templates)`,
      )
    }
    if (templates.outdated.length > 0) {
      write(
        `  [outdated] ${templates.directory} (${templates.outdated.length} differ from bundled templates: ${templates.outdated.join(', ')})`,
      )
    }
  }

  write('Default Flows:')
  for (const flowName of DEFAULT_FLOW_NAMES) {
    const flowPath = join(root, 'flows', `${flowName}.md`)
    const entry = await lstatOrNull(flowPath)
    if (entry?.isFile()) {
      write(`  [ok] ${flowName} (${flowPath})`)
    } else {
      hasMissing = true
      write(`  [missing] ${flowName} (${flowPath})`)
    }
  }

  write('Hooks:')
  for (const name of PREFERENCE_HOOKS) {
    const hookFile = join(root, 'hooks', name, 'HOOK.md')
    const entry = await lstatOrNull(hookFile)
    if (entry?.isFile()) {
      write(`  [ok] ${name} (${hookFile})`)
    } else {
      hasMissing = true
      write(`  [missing] ${name} (${hookFile})`)
    }
  }
  for (const name of OPTIONAL_HOOKS) {
    const hookFile = join(root, 'hooks', name, 'HOOK.md')
    const entry = await lstatOrNull(hookFile)
    if (entry?.isFile()) {
      write(`  [ok] ${name} (${hookFile})`)
    } else {
      write(`  [optional] ${name} (${hookFile} not configured)`)
    }
  }

  write('Harness Usage Hooks:')
  const harnessHooks = await HarnessHookService.withOptions({
    home: options.home,
    env,
  }).inspectAll()
  const detectedHooks = harnessHooks.filter((item) => item.detected)
  if (detectedHooks.length === 0) {
    write('  [none] no supported coding harnesses detected')
  } else {
    for (const item of detectedHooks) {
      if (item.status === 'installed') {
        write(`  [ok] ${item.harness} (${item.file})`)
      } else if (item.status === 'missing') {
        hasMissing = true
        write(`  [missing] ${item.harness} (${item.file}; run \`difflab doctor --fix\` to install)`)
      } else if (item.status === 'outdated') {
        hasMissing = true
        write(
          `  [outdated] ${item.harness} (${item.file}; run \`difflab doctor --fix\` to upgrade)`,
        )
      } else if (item.status === 'invalid') {
        hasMissing = true
        write(`  [invalid] ${item.harness} (${item.detail ?? item.file})`)
      }
    }
  }

  const legacyProjects = await lstatOrNull(paths.legacyProjects)
  const workspacesDir = await lstatOrNull(paths.workspaces)
  if (
    (legacyProjects &&
      !legacyProjects.isSymbolicLink() &&
      legacyProjects.isDirectory() &&
      !workspacesDir) ||
    (!env.DIFFLAB_ORG && Boolean(env.DIFFLAB_WORKSPACE))
  ) {
    write('Taxonomy:')
    if (
      legacyProjects &&
      !legacyProjects.isSymbolicLink() &&
      legacyProjects.isDirectory() &&
      !workspacesDir
    ) {
      write(
        `  [legacy] ${paths.legacyProjects} should migrate to ${paths.workspaces} (run \`difflab migrate\`)`,
      )
    }
    if (!env.DIFFLAB_ORG && Boolean(env.DIFFLAB_WORKSPACE)) {
      write('  [deprecated] DIFFLAB_WORKSPACE is set; switch to DIFFLAB_ORG')
    }
  }

  write('')
  if (hasMissing) {
    write('Install missing dependencies above, or run this in a coding agent.')
    write(
      'Agent note: ask the user whether you must install or configure missing items for them before running changes.',
    )
  } else {
    write('Difflab machine setup is ready.')
  }
}

/** Install or update `$DIFFLAB_HOME/config.yaml`, bundled templates, default flows, and mux/agent hooks safely. */
export async function runSetupInstall(
  write: (message: string) => void,
  options: SetupInstallOptions = {},
): Promise<SetupInstallResult> {
  const env = options.env ?? process.env
  const paths = resolveDifflabPaths(options.home, env)
  const root = paths.root
  const force = options.force === true
  const installAll = !options.flows && !options.hooks
  const installFlows = installAll || options.flows === true
  const installHooks = installAll || options.hooks === true

  const written: string[] = []
  const skipped: string[] = []

  // 1. Unpack bundled templates (idempotent; TemplateService preserves customized files).
  const templateService = options.templateService ?? new TemplateService({ home: options.home })
  await templateService.listTemplates()

  // 2. Write or update $DIFFLAB_HOME/config.yaml.
  const currentConfig = await readUserConfig(root, { env }).catch(() => defaultUserConfig())
  const mux: MuxBackend = options.mux ?? currentConfig.runner.mux
  const agent: CodingHarnessKind = options.agent ?? currentConfig.runner.agent
  const maxConcurrency = options.maxConcurrency ?? currentConfig.runner.maxConcurrency
  const projectsDir = options.projectsDir ?? currentConfig.runner.projectsDir

  const nextConfig: UserConfig = {
    ...currentConfig,
    runner: {
      ...currentConfig.runner,
      mux,
      agent,
      maxConcurrency,
      projectsDir,
    },
    harnesses: {
      ...currentConfig.harnesses,
      default: agent,
    },
  }
  const cfgPath = userConfigPath(root)
  await writeUserConfig(root, nextConfig)
  written.push(cfgPath)
  write(`[written] ${cfgPath}`)

  // 3. Install bundled default flows from difflab-templates.
  if (installFlows) {
    const flowsDir = join(root, 'flows')
    await mkdir(flowsDir, { recursive: true })
    for (const flowName of DEFAULT_FLOW_NAMES) {
      const target = join(flowsDir, `${flowName}.md`)
      const exists = Boolean(await lstatOrNull(target))
      if (exists && !force) {
        skipped.push(target)
        write(`[skipped] ${target} (exists; pass --force to overwrite)`)
        continue
      }
      await writeFile(target, BUNDLED_DEFAULT_FLOWS[flowName], 'utf8')
      written.push(target)
      write(`[written] ${target}`)
    }
  }

  // 4. Generate tailored canonical HOOK.md files for the unified preference hooks.
  if (installHooks) {
    const hookRenderOptions = {
      mux,
      agent,
      session: nextConfig.runner.session,
      projectsDir,
      maxConcurrency,
    }
    const hookFiles: Array<[string, string]> = [
      [
        join(root, 'hooks', 'on-request-worktree', 'HOOK.md'),
        renderWorktreeHook(hookRenderOptions),
      ],
      [
        join(root, 'hooks', 'on-release-worktree', 'HOOK.md'),
        renderReleaseWorktreeHook(hookRenderOptions),
      ],
      [
        join(root, 'hooks', 'on-remote-delegation', 'HOOK.md'),
        renderRemoteDelegationHook(hookRenderOptions),
      ],
      [join(root, 'hooks', 'on-batch-create', 'HOOK.md'), renderBatchCreateHook()],
      [join(root, 'hooks', 'on-batch-go', 'HOOK.md'), renderBatchGoHook(hookRenderOptions)],
      [join(root, 'hooks', 'on-batch-sync', 'HOOK.md'), renderBatchSyncHook(hookRenderOptions)],
    ]
    for (const [target, content] of hookFiles) {
      const exists = Boolean(await lstatOrNull(target))
      if (exists && !force) {
        skipped.push(target)
        write(`[skipped] ${target} (exists; pass --force to overwrite)`)
        continue
      }
      await mkdir(join(target, '..'), { recursive: true })
      await writeFile(target, content, 'utf8')
      written.push(target)
      write(`[written] ${target}`)
    }

    // 5. Install native per-harness usage hooks for any detected coding harnesses (fail-open).
    const hookResults = await HarnessHookService.withOptions({
      home: options.home,
      env,
    })
      .installDetected()
      .catch(() => [])
    for (const item of hookResults) {
      if (item.status === 'installed' || item.status === 'updated') {
        written.push(item.file)
        write(`[${item.status}] ${item.harness} usage hook (${item.file})`)
      } else if (item.status === 'existing') {
        skipped.push(item.file)
      } else if (item.status === 'skipped_invalid') {
        write(`[warn] ${item.harness} usage hook skipped (${item.detail ?? item.file})`)
      }
    }
  }

  return { configPath: cfgPath, written, skipped }
}

// Helpers ---------------------------------------------------------------------
function checkBun(
  env: NodeJS.ProcessEnv,
): { ok: true; version: string } | { ok: false; detail: string } {
  const raw = probeCommandVersion('bun', env)
  if (!raw) {
    return { ok: false, detail: 'bun >= 1.4.2 (install Bun 1.4.2 or later and add it to PATH)' }
  }
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw)
  if (!match) {
    return { ok: false, detail: `bun >= 1.4.2 (unrecognized version output: ${raw})` }
  }
  const parsed = [Number(match[1]), Number(match[2]), Number(match[3])] as const
  if (!meetsMinVersion(parsed, MIN_BUN_VERSION)) {
    return {
      ok: false,
      detail: `bun >= 1.4.2 (found ${match[0]}; upgrade Bun to 1.4.2 or later)`,
    }
  }
  return { ok: true, version: match[0] }
}

function meetsMinVersion(
  actual: readonly [number, number, number],
  minimum: readonly [number, number, number],
): boolean {
  for (let index = 0; index < minimum.length; index += 1) {
    if (actual[index] > minimum[index]) return true
    if (actual[index] < minimum[index]) return false
  }
  return true
}
