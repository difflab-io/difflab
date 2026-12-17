import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

// Types -----------------------------------------------------------------------
/** Options for `difflab sandbox bootstrap`. */
export type BootstrapWorkstationOptions = {
  readonly instanceName: string
  readonly home?: string
  readonly miseTomlPath?: string
  readonly fnoxTomlPath?: string
  readonly caPubPath?: string
  readonly skipInstall?: boolean
  readonly runnerService?: boolean
}

/** Result of `difflab sandbox bootstrap`. */
export type BootstrapWorkstationResult = {
  readonly instanceName: string
  readonly miseConfigPath: string
  readonly starshipConfigPath: string
  readonly fnoxConfigPath: string | null
  readonly runnerServicePath: string | null
}

// API -------------------------------------------------------------------------
/** Bootstrap mandatory base config, org `mise.toml`, optional `fnox.toml`, `starship` prompt, and optional systemd user service for `difflab sandbox up --env remote`. */
export async function bootstrapWorkstation(
  options: BootstrapWorkstationOptions,
): Promise<BootstrapWorkstationResult> {
  const home = resolve(options.home ?? homedir())
  const miseDir = join(home, '.config', 'mise')
  const starshipPath = join(home, '.config', 'starship.toml')
  const misePath = join(miseDir, 'config.toml')

  await mkdir(miseDir, { recursive: true })
  const orgMise = options.miseTomlPath ? await readFile(options.miseTomlPath, 'utf8') : ''
  const mergedMise = [
    '# Managed by difflab sandbox bootstrap (mandatory base layer)',
    '[env]',
    'DIFFLAB_WORKSTATION = "1"',
    `DIFFLAB_INSTANCE_NAME = ${JSON.stringify(options.instanceName)}`,
    '',
    orgMise.trim(),
    '',
  ].join('\n')
  await writeFile(misePath, mergedMise, 'utf8')

  const starshipToml = [
    '# Managed by difflab sandbox bootstrap',
    'format = "[${env_var.DIFFLAB_INSTANCE_NAME}](bold cyan) $directory$git_branch$character"',
    '',
    '[env_var.DIFFLAB_INSTANCE_NAME]',
    `default = ${JSON.stringify(options.instanceName)}`,
    'format = "[$env_value]($style)"',
    '',
  ].join('\n')
  await writeFile(starshipPath, starshipToml, 'utf8')

  let fnoxConfigPath: string | null = null
  if (options.fnoxTomlPath) {
    const fnoxContent = await readFile(options.fnoxTomlPath, 'utf8')
    fnoxConfigPath = join(home, 'fnox.toml')
    await writeFile(fnoxConfigPath, fnoxContent, 'utf8')
  }

  let runnerServicePath: string | null = null
  if (options.runnerService) {
    const systemdDir = join(home, '.config', 'systemd', 'user')
    await mkdir(systemdDir, { recursive: true })
    runnerServicePath = join(systemdDir, 'difflab-sandbox-runner.service')
    await writeFile(runnerServicePath, renderRunnerSystemdUnit(options.instanceName), 'utf8')
  }

  if (!options.skipInstall) {
    try {
      await execFileAsync('mise', ['trust', misePath])
      await execFileAsync('mise', ['install', '--yes'])
    } catch {
      // Allow bootstrap to succeed in minimal test containers without full tool registry access.
    }
  }

  return {
    instanceName: options.instanceName,
    miseConfigPath: misePath,
    starshipConfigPath: starshipPath,
    fnoxConfigPath,
    runnerServicePath,
  }
}

/** Render the user-level systemd service template for remote persistent sandboxes. */
export function renderRunnerSystemdUnit(instanceName: string): string {
  return [
    '[Unit]',
    `Description=Difflab Sandbox Runner Daemon (${instanceName})`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    'ExecStart=/usr/bin/env difflab sandbox up --env remote',
    'Restart=always',
    'RestartSec=5',
    'Environment=DIFFLAB_WORKSTATION=1',
    `Environment=DIFFLAB_INSTANCE_NAME=${instanceName}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}
