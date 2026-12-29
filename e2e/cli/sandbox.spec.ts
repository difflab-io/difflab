import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const DOCKER_AVAILABLE = await isDockerAvailable()
const describeDocker = DOCKER_AVAILABLE ? describe : describe.skip

// Tests -----------------------------------------------------------------------
describe('When a user bootstraps a local workstation', () => {
  describe('Given an organization tool configuration', () => {
    let ctx: E2ETestContext
    let miseConfig = ''
    let starshipConfig = ''
    let fnoxConfig = ''

    beforeAll(async () => {
      ctx = await createE2EContext('cli', 'sandbox', 'local-bootstrap')
      const orgMise = join(ctx.workspaceDir, 'org-mise.toml')
      const orgFnox = join(ctx.workspaceDir, 'org-fnox.toml')
      await writeFile(orgMise, '[tools]\nnode = "22"\n', 'utf8')
      await writeFile(orgFnox, '[secrets]\nEXAMPLE_REF = { provider = "gcp-sm" }\n', 'utf8')

      const res = await ctx.runCli(
        [
          'sandbox',
          'bootstrap',
          '--instance-name',
          'difflab-local-dev',
          '--mise-toml',
          orgMise,
          '--fnox-toml',
          orgFnox,
          '--skip-install',
        ],
        {
          cwd: ctx.workspaceDir,
          env: { HOME: ctx.difflabHome },
        },
      )
      expect(res.exitCode).toBe(0)

      miseConfig = await readFile(join(ctx.difflabHome, '.config', 'mise', 'config.toml'), 'utf8')
      starshipConfig = await readFile(join(ctx.difflabHome, '.config', 'starship.toml'), 'utf8')
      fnoxConfig = await readFile(join(ctx.difflabHome, 'fnox.toml'), 'utf8')
    })

    afterAll(async () => {
      await ctx?.cleanup()
    })

    it('writes the workstation instance name and org tools to mise config', () => {
      expect(miseConfig).toContain('DIFFLAB_INSTANCE_NAME = "difflab-local-dev"')
      expect(miseConfig).toContain('node = "22"')
    })

    it('configures the starship prompt with the instance name', () => {
      expect(starshipConfig).toContain('DIFFLAB_INSTANCE_NAME')
      expect(starshipConfig).toContain('difflab-local-dev')
    })

    it('copies optional fnox secret references without plaintext secrets', () => {
      expect(fnoxConfig).toContain('EXAMPLE_REF')
    })

    it('omits legacy SSH User CA, bastion, and remote SSH flags from CLI help', async () => {
      const [attachHelp, bootstrapHelp, upHelp, flowHelp] = await Promise.all([
        ctx.runCli(['sandbox', 'attach', '--help'], { cwd: ctx.workspaceDir }),
        ctx.runCli(['sandbox', 'bootstrap', '--help'], { cwd: ctx.workspaceDir }),
        ctx.runCli(['sandbox', 'up', '--help'], { cwd: ctx.workspaceDir }),
        ctx.runCli(['flow', 'go', '--help'], { cwd: ctx.workspaceDir }),
      ])
      expect(attachHelp.stdout).not.toContain('--direct-ssh')
      expect(attachHelp.stdout).not.toContain('--org')
      expect(bootstrapHelp.stdout).not.toContain('--ca-pub')
      expect(upHelp.stdout).not.toContain('--ws-url')
      expect(upHelp.stdout).not.toContain('--transport')
      expect(flowHelp.stdout).not.toContain('--remote')
    })
  })
})

describe('When a user runs a local Docker workstation flow', () => {
  describeDocker('Given local Docker workstation mode', () => {
    let ctx: E2ETestContext
    let repoDir = ''
    let containerIdFirst = ''
    let containerIdSecond = ''
    let flowMarkdown = ''

    beforeAll(async () => {
      await removeWorkstationContainers()
      ctx = await createE2EContext('cli', 'sandbox', 'local-docker')
      repoDir = join(ctx.difflabHome, 'repo')
      await mkdir(repoDir, { recursive: true })

      const first = await ctx.runCli(
        [
          'flow',
          'go',
          'docker-probe',
          '--local-mode',
          'docker',
          '--docker-image',
          'debian:bookworm-slim',
          '--command',
          'echo "DOCKER_OK" > docker-probe.txt',
        ],
        {
          cwd: repoDir,
          env: { HOME: ctx.difflabHome },
          timeoutMs: 60_000,
        },
      )
      if (first.exitCode !== 0) {
        throw new Error(`first docker flow failed: ${first.stderr || first.stdout}`)
      }
      containerIdFirst = await inspectWorkstationContainerId()

      const second = await ctx.runCli(
        [
          'flow',
          'go',
          'docker-probe',
          '--local-mode',
          'docker',
          '--docker-image',
          'debian:bookworm-slim',
          '--command',
          'echo "DOCKER_REUSE_OK" >> docker-probe.txt',
        ],
        {
          cwd: repoDir,
          env: { HOME: ctx.difflabHome },
          timeoutMs: 60_000,
        },
      )
      if (second.exitCode !== 0) {
        throw new Error(`second docker flow failed: ${second.stderr || second.stdout}`)
      }
      containerIdSecond = await inspectWorkstationContainerId()

      const match = /->\s+(.+FLOW\.md)/.exec(first.stdout)
      flowMarkdown = match?.[1] ? await readFile(match[1].trim(), 'utf8') : ''
    }, 60_000)

    afterAll(async () => {
      await removeWorkstationContainers()
      await ctx?.cleanup()
    })

    it('mounts host HOME so workspace files persist on the host', async () => {
      const marker = await readFile(join(repoDir, 'docker-probe.txt'), 'utf8')
      expect(marker).toContain('DOCKER_OK')
      expect(marker).toContain('DOCKER_REUSE_OK')
      expect(flowMarkdown).toContain('local (docker')
    })

    it('reuses the same workstation container across runs', () => {
      expect(containerIdFirst).toBeTruthy()
      expect(containerIdSecond).toBe(containerIdFirst)
    })
  })
})

// Helpers ---------------------------------------------------------------------
async function isDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync('docker', ['info'])
    return true
  } catch {
    return false
  }
}

async function inspectWorkstationContainerId(): Promise<string> {
  const { stdout } = await execFileAsync('docker', [
    'ps',
    '-q',
    '--filter',
    'name=difflab-workstation-',
  ])
  return stdout.trim().split('\n')[0] ?? ''
}

async function removeWorkstationContainers(): Promise<void> {
  try {
    const { stdout } = await execFileAsync('docker', [
      'ps',
      '-aq',
      '--filter',
      'name=difflab-workstation-',
    ])
    const ids = stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    if (ids.length > 0) {
      await execFileAsync('docker', ['rm', '-f', ...ids])
    }
  } catch {
    // Ignore cleanup errors when no workstation containers exist.
  }
}
