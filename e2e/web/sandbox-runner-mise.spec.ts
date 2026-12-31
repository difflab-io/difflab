import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { REPO_ROOT } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const ENABLE_SANDBOX_RUNNER_E2E = process.env.DIFFLAB_E2E_SANDBOX_RUNNER === '1'
const KEEP_IMAGE = process.env.DIFFLAB_E2E_KEEP_IMAGE === '1'
const IMAGE_TAG =
  process.env.DIFFLAB_E2E_SANDBOX_RUNNER_IMAGE?.trim() || 'difflab-sandbox-runner:mise-e2e'
const OUTPUT_DIR = join(REPO_ROOT, 'e2e', 'outputs', 'web', 'sandbox-runner-mise')
const TEST_MISE_TOOL = 'uv'
const TEST_MISE_TOOL_VERSION = '0.7.12'

interface DockerInspectConfig {
  User?: string
  WorkingDir?: string
  ExposedPorts?: Record<string, unknown> | null
  Env?: string[]
  Cmd?: string[]
}

interface DockerInspectResult {
  Id: string
  Os: string
  Architecture: string
  Config: DockerInspectConfig
}

interface CommandResult {
  command: string
  exitCode: number
  stdout: string
  stderr: string
}

let builtImageByTest = false
let workspaceDir = ''
let inspectResult: DockerInspectResult

// Tests -----------------------------------------------------------------------
describe.skipIf(!ENABLE_SANDBOX_RUNNER_E2E)(
  'given a built difflab-sandbox-runner Debian Slim OCI image with preinstalled mise',
  () => {
    beforeAll(async () => {
      await rm(OUTPUT_DIR, { recursive: true, force: true })
      await mkdir(OUTPUT_DIR, { recursive: true })

      workspaceDir = await mkdtemp(join(tmpdir(), 'difflab-sandbox-mise-'))
      await chmod(workspaceDir, 0o777)

      if (!process.env.DIFFLAB_E2E_SANDBOX_RUNNER_IMAGE?.trim()) {
        await execFileAsync(
          'docker',
          [
            'build',
            '-f',
            'apps/difflab-web/Dockerfile',
            '--target',
            'sandbox-runner',
            '-t',
            IMAGE_TAG,
            '.',
          ],
          { cwd: REPO_ROOT, maxBuffer: 50 * 1024 * 1024 },
        )
        builtImageByTest = true
      }

      const { stdout } = await execFileAsync('docker', ['inspect', IMAGE_TAG], {
        cwd: REPO_ROOT,
        maxBuffer: 10 * 1024 * 1024,
      })
      const parsed = JSON.parse(stdout) as DockerInspectResult[]
      const first = parsed[0]
      if (!first) {
        throw new Error(`docker inspect returned no entries for ${IMAGE_TAG}`)
      }
      inspectResult = first

      await writeFile(
        join(OUTPUT_DIR, 'docker-inspect.json'),
        JSON.stringify(
          {
            image: IMAGE_TAG,
            os: inspectResult.Os,
            architecture: inspectResult.Architecture,
            user: inspectResult.Config.User,
            workingDir: inspectResult.Config.WorkingDir,
            exposedPorts: inspectResult.Config.ExposedPorts ?? null,
            env: inspectResult.Config.Env ?? [],
            cmd: inspectResult.Config.Cmd ?? [],
          },
          null,
          2,
        ),
        'utf8',
      )
    })

    it('when inspecting OCI image metadata, then it runs as non-root 10001:10001 with zero exposed ports and non-interactive mise env defaults', () => {
      // Arrange
      const envEntries = inspectResult.Config.Env ?? []
      const pathEntry = envEntries.find((entry) => entry.startsWith('PATH='))

      // Act
      const exposedPortKeys = Object.keys(inspectResult.Config.ExposedPorts ?? {})

      // Assert
      expect(inspectResult.Config.User).toBe('10001:10001')
      expect(inspectResult.Config.WorkingDir).toBe('/workspace')
      expect(exposedPortKeys).toEqual([])
      expect(envEntries).toContain('HOME=/home/difflab')
      expect(envEntries).toContain('MISE_YES=1')
      expect(envEntries).toContain('MISE_TRUSTED_CONFIG_PATHS=/workspace')
      expect(pathEntry).toBeDefined()
      expect(
        pathEntry?.startsWith(
          'PATH=/home/difflab/.local/share/mise/shims:/home/difflab/.local/bin:',
        ),
      ).toBe(true)
    })

    describe('when running baseline container probes as the default non-root user', () => {
      let probeRun: CommandResult
      let loginShellRun: CommandResult

      beforeAll(async () => {
        probeRun = await runContainerCommand(IMAGE_TAG, [
          'bash',
          '-c',
          [
            'set -eu',
            'echo "uid=$(id -u)"',
            'echo "gid=$(id -g)"',
            'echo "home=$HOME"',
            'echo "mise_yes=$MISE_YES"',
            'echo "mise_trusted=$MISE_TRUSTED_CONFIG_PATHS"',
            'echo "path=$PATH"',
            'grep -E "^(ID|PRETTY_NAME)=" /etc/os-release',
            'ldd_line="$(ldd --version | head -n 1 || true)"',
            'echo "ldd=$ldd_line"',
            'if command -v sshd >/dev/null 2>&1 || [ -e /usr/sbin/sshd ]; then echo "sshd=present"; exit 1; else echo "sshd=absent"; fi',
            'touch /home/difflab/.write-check && rm -f /home/difflab/.write-check && echo "home_writable=yes"',
            'touch /workspace/.write-check && rm -f /workspace/.write-check && echo "workspace_writable=yes"',
            'echo "mise=$(mise --version)"',
            'echo "curl=$(curl --version | head -n 1)"',
            'echo "git=$(git --version)"',
            'echo "bash=$(bash --version | head -n 1)"',
            'echo "tmux=$(tmux -V)"',
            'echo "tar=$(tar --version | head -n 1)"',
            'echo "xz=$(xz --version | head -n 1)"',
            'echo "difflab=$(difflab --version)"',
            'echo "pi=$(pi --version)"',
          ].join('; '),
        ])

        loginShellRun = await runContainerCommand(IMAGE_TAG, [
          'bash',
          '-lc',
          'set -eu; echo "login_path=$PATH"; echo "login_mise=$(mise --version)"; echo "login_pi=$(pi --version)"',
        ])

        await writeFile(
          join(OUTPUT_DIR, 'container-probes.log'),
          formatCommandTrace('non-login-probes', probeRun) +
            '\n' +
            formatCommandTrace('login-shell-probes', loginShellRun),
          'utf8',
        )
      })

      it('then id -u is 10001 on Debian Slim glibc with writable /home/difflab and /workspace', () => {
        // Arrange / Act (executed in beforeAll)
        const out = probeRun.stdout

        // Assert
        expect(probeRun.exitCode).toBe(0)
        expect(out).toContain('uid=10001')
        expect(out).toContain('gid=10001')
        expect(out).toContain('ID=debian')
        expect(out).toContain('GLIBC')
        expect(out).toContain('home_writable=yes')
        expect(out).toContain('workspace_writable=yes')
      })

      it('then zero sshd binary exists and mise, core tools, difflab, and pi execute in both non-login and login shells', () => {
        // Arrange / Act (executed in beforeAll)
        const out = probeRun.stdout

        // Assert
        expect(probeRun.exitCode).toBe(0)
        expect(out).toContain('sshd=absent')
        expect(out).toMatch(/mise=\d{4}\.\d+\.\d+/)
        expect(out).toContain('curl=curl ')
        expect(out).toContain('git=git version ')
        expect(out).toContain('bash=GNU bash')
        expect(out).toContain('tmux=tmux ')
        expect(out).toContain('tar=tar ')
        expect(out).toContain('xz=xz ')
        expect(out).toMatch(/difflab=\S+/)
        expect(out).toMatch(/pi=\d+\.\d+\.\d+/)

        expect(loginShellRun.exitCode).toBe(0)
        expect(loginShellRun.stdout).toContain('/home/difflab/.local/share/mise/shims')
        expect(loginShellRun.stdout).toMatch(/login_mise=\d{4}\.\d+\.\d+/)
        expect(loginShellRun.stdout).toMatch(/login_pi=\d+\.\d+\.\d+/)
      })
    })

    describe('when mounting /workspace/mise.toml and running non-interactive mise install', () => {
      let bootstrapRun: CommandResult

      beforeAll(async () => {
        const miseToml = `[tools]\n${TEST_MISE_TOOL} = "${TEST_MISE_TOOL_VERSION}"\n`
        await writeFile(join(workspaceDir, 'mise.toml'), miseToml, 'utf8')

        bootstrapRun = await runContainerCommand(
          IMAGE_TAG,
          [
            'bash',
            '-c',
            [
              'set -eu',
              'echo "=== BEFORE ==="',
              'cat /workspace/mise.toml',
              `if command -v ${TEST_MISE_TOOL} >/dev/null 2>&1; then echo "before_tool=present"; else echo "before_tool=absent"; fi`,
              'echo "=== ACTION: mise install ==="',
              'mise install </dev/null',
              'echo "=== AFTER ==="',
              `echo "shim_path=$(command -v ${TEST_MISE_TOOL})"`,
              `echo "tool_version=$(${TEST_MISE_TOOL} --version)"`,
              `real_bin="$(mise which ${TEST_MISE_TOOL})"`,
              'echo "real_bin=$real_bin"',
              'ldd "$real_bin" | grep -E "libc\\.so\\.6" | head -n 1',
            ].join('; '),
          ],
          ['-v', `${workspaceDir}:/workspace`],
        )

        await writeFile(
          join(OUTPUT_DIR, 'mise-bootstrap.log'),
          formatCommandTrace('mise-bootstrap', bootstrapRun),
          'utf8',
        )
      })

      it('then mise installs the declared glibc tool non-interactively with exit 0', () => {
        // Arrange / Act (executed in beforeAll)
        const out = bootstrapRun.stdout

        // Assert
        expect(bootstrapRun.exitCode).toBe(0)
        expect(out).toContain('before_tool=absent')
        expect(out).toContain(`tool_version=${TEST_MISE_TOOL} ${TEST_MISE_TOOL_VERSION}`)
      })

      it('then the installed glibc binary runs via the /home/difflab/.local/share/mise/shims PATH shim', () => {
        // Arrange / Act (executed in beforeAll)
        const out = bootstrapRun.stdout

        // Assert
        expect(out).toContain(`shim_path=/home/difflab/.local/share/mise/shims/${TEST_MISE_TOOL}`)
        expect(out).toContain('libc.so.6')
      })
    })
  },
)

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  if (workspaceDir) {
    await rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined)
  }
  if (builtImageByTest && !KEEP_IMAGE) {
    await execFileAsync('docker', ['rmi', '-f', IMAGE_TAG]).catch(() => undefined)
  }
})

// Helpers ---------------------------------------------------------------------
async function runContainerCommand(
  image: string,
  command: string[],
  extraDockerArgs: string[] = [],
): Promise<CommandResult> {
  const args = ['run', '--rm', ...extraDockerArgs, image, ...command]
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, {
      cwd: REPO_ROOT,
      maxBuffer: 20 * 1024 * 1024,
    })
    return {
      command: `docker ${args.join(' ')}`,
      exitCode: 0,
      stdout,
      stderr,
    }
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string; message?: string }
    return {
      command: `docker ${args.join(' ')}`,
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? err.message ?? '',
    }
  }
}

function formatCommandTrace(label: string, trace: CommandResult): string {
  const badge = trace.exitCode === 0 ? '🟢 exit_code: 0' : `🔴 exit_code: ${trace.exitCode}`
  return [
    `### ${label}`,
    `$ ${trace.command}`,
    badge,
    '--- stdout ---',
    trace.stdout.trimEnd(),
    ...(trace.stderr.trim() ? ['--- stderr ---', trace.stderr.trimEnd()] : []),
    '',
  ].join('\n')
}
