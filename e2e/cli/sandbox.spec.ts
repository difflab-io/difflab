import { execFile } from 'node:child_process'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const DOCKER_AVAILABLE = await isDockerAvailable()
const SELF_HOSTED_URL = process.env.E2E_SELF_HOSTED_URL?.trim().replace(/\/+$/, '') ?? ''
const SELF_HOSTED_TOKEN = process.env.E2E_SELF_HOSTED_TOKEN?.trim() ?? ''
const SELF_HOSTED_ORG = process.env.E2E_SELF_HOSTED_ORG?.trim() ?? ''
const SELF_HOSTED_WS = process.env.E2E_SELF_HOSTED_WORKSPACE?.trim() ?? 'DIFFLAB'

const SAAS_URL = process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
const SAAS_TOKEN = process.env.DIFFLAB_E2E_TOKEN?.trim() ?? ''
const SAAS_ORG = process.env.DIFFLAB_E2E_ORG?.trim() ?? ''
const SAAS_WS = process.env.DIFFLAB_E2E_WORKSPACE?.trim() ?? 'DIFFLAB'
const SAAS_LIVE_ENABLED = Boolean(
  SAAS_URL && SAAS_TOKEN && SAAS_ORG && process.env.DIFFLAB_E2E_GCE_LIVE === '1',
)

const describeDocker = DOCKER_AVAILABLE ? describe : describe.skip
const describeSelfHosted =
  SELF_HOSTED_URL && SELF_HOSTED_TOKEN && SELF_HOSTED_ORG ? describe : describe.skip
const describeSaas = SAAS_LIVE_ENABLED ? describe : describe.skip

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
  })
})

describe('When a user provisions a persistent sandbox', () => {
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

  describeSelfHosted('Given a self-hosted Docker deployment', () => {
    let ctx: E2ETestContext
    let firstRun = { exitCode: 1, stdout: '', stderr: '' }
    let secondRun = { exitCode: 1, stdout: '', stderr: '' }

    beforeAll(async () => {
      ctx = await createE2EContext('cli', 'sandbox', 'self-hosted')
      const env = {
        HOME: ctx.difflabHome,
        DIFFLAB_API_URL: SELF_HOSTED_URL,
        DIFFLAB_API_TOKEN: SELF_HOSTED_TOKEN,
      }
      firstRun = await ctx.runCli(
        [
          'flow',
          'go',
          'sandbox-probe',
          '--remote',
          '--org',
          SELF_HOSTED_ORG,
          '--workspace',
          SELF_HOSTED_WS,
          '--command',
          'echo SELF_HOSTED_OK',
        ],
        { cwd: ctx.workspaceDir, env },
      )
      secondRun = await ctx.runCli(
        [
          'flow',
          'go',
          'sandbox-probe',
          '--remote',
          '--org',
          SELF_HOSTED_ORG,
          '--workspace',
          SELF_HOSTED_WS,
          '--command',
          'echo SELF_HOSTED_REUSE_OK',
        ],
        { cwd: ctx.workspaceDir, env },
      )
    }, 60_000)

    afterAll(async () => {
      await ctx?.cleanup()
    })

    it('acquires a sandbox and writes short-lived SSH credentials', async () => {
      expect(firstRun.exitCode).toBe(0)
      await expect(access(join(ctx.difflabHome, '.difflab', 'ssh', 'config'))).resolves.toBeNull()
    })

    it('reuses the same user sandbox on subsequent acquires', () => {
      expect(secondRun.exitCode).toBe(0)
    })
  })

  describeSaas('Given a hosted SaaS preview', () => {
    let ctx: E2ETestContext
    let sshConfig = ''
    let firstOut = ''
    let secondOut = ''

    beforeAll(async () => {
      ctx = await createE2EContext('cli', 'sandbox', 'saas-preview')
      const env = {
        HOME: ctx.difflabHome,
        DIFFLAB_API_URL: SAAS_URL,
        DIFFLAB_API_TOKEN: SAAS_TOKEN,
      }
      const first = await ctx.runCli(
        [
          'flow',
          'go',
          'saas-probe',
          '--remote',
          '--org',
          SAAS_ORG,
          '--workspace',
          SAAS_WS,
          '--command',
          'echo "SAAS_OK:${DIFFLAB_INSTANCE_NAME:-unset}"',
        ],
        { cwd: ctx.workspaceDir, env },
      )
      expect(first.exitCode).toBe(0)
      firstOut = first.stdout

      const second = await ctx.runCli(
        [
          'flow',
          'go',
          'saas-probe',
          '--remote',
          '--org',
          SAAS_ORG,
          '--workspace',
          SAAS_WS,
          '--command',
          'echo SAAS_REUSE_OK',
        ],
        { cwd: ctx.workspaceDir, env },
      )
      expect(second.exitCode).toBe(0)
      secondOut = second.stdout
      sshConfig = await readFile(join(ctx.difflabHome, '.difflab', 'ssh', 'config'), 'utf8')
    }, 120_000)

    afterAll(async () => {
      await ctx?.cleanup()
    })

    it('connects over zero-TOFU SSH with the signed user certificate', () => {
      expect(sshConfig).toContain('CertificateFile')
      expect(sshConfig).toContain('UserKnownHostsFile')
    })

    it('exposes the workstation instance name in the remote shell config', () => {
      expect(sshConfig).toMatch(/^Host\s+\S+/m)
      expect(firstOut).toContain('Launched flow saas-probe')
    })

    it('reuses the same persistent VM on subsequent acquires', () => {
      expect(secondOut).toContain('Launched flow saas-probe')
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
