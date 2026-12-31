import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'bun:test'

// Setup -----------------------------------------------------------------------
const REPO_ROOT = path.resolve(import.meta.dir, '../..')
const OUTPUT_DIR = path.join(REPO_ROOT, 'e2e', 'outputs', 'web', 'ghcr-publish')

interface CommandTrace {
  command: string
  exitCode: number
  stdout: string
  stderr: string
}

interface WorkflowStep {
  name?: string
  uses?: string
  run?: string
  with?: Record<string, unknown>
  env?: Record<string, unknown>
}

interface WorkflowJob {
  needs?: string | string[]
  if?: string
  permissions?: Record<string, string>
  outputs?: Record<string, string>
  steps?: WorkflowStep[]
}

interface WorkflowDoc {
  jobs?: Record<string, WorkflowJob>
}

let stableDefault: CommandTrace
let stableExplicitV: CommandTrace
let stableExplicitPlain: CommandTrace
let stableRejectedPrerelease: CommandTrace
let stableRejectedMalformed: CommandTrace
let rcDefault: CommandTrace
let rcExplicitV: CommandTrace
let rcRejectedStable: CommandTrace
let rcRejectedMalformed: CommandTrace
let onMergeWorkflow: WorkflowDoc
let onCommitWorkflow: WorkflowDoc

beforeAll(async () => {
  await mkdir(OUTPUT_DIR, { recursive: true })

  ;[
    stableDefault,
    stableExplicitV,
    stableExplicitPlain,
    stableRejectedPrerelease,
    stableRejectedMalformed,
    rcDefault,
    rcExplicitV,
    rcRejectedStable,
    rcRejectedMalformed,
  ] = await Promise.all([
    runMiseTask('publish', { PREMISE_TEMPLATE_TEST: '1' }),
    runMiseTask('publish', {
      PREMISE_TEMPLATE_TEST: '1',
      PREMISE_PUBLISH_VERSION: 'v1.4.2',
    }),
    runMiseTask('publish', {
      PREMISE_TEMPLATE_TEST: '1',
      PREMISE_PUBLISH_VERSION: '0.30.1',
    }),
    runMiseTask('publish', {
      PREMISE_TEMPLATE_TEST: '1',
      PREMISE_PUBLISH_VERSION: '0.30.2-rc.1',
    }),
    runMiseTask('publish', {
      PREMISE_TEMPLATE_TEST: '1',
      PREMISE_PUBLISH_VERSION: 'not-a-semver',
    }),
    runMiseTask('publish:rc', { PREMISE_TEMPLATE_TEST: '1' }),
    runMiseTask('publish:rc', {
      PREMISE_TEMPLATE_TEST: '1',
      PREMISE_PUBLISH_VERSION: 'v0.30.2-rc.4',
    }),
    runMiseTask('publish:rc', {
      PREMISE_TEMPLATE_TEST: '1',
      PREMISE_PUBLISH_VERSION: '0.30.1',
    }),
    runMiseTask('publish:rc', {
      PREMISE_TEMPLATE_TEST: '1',
      PREMISE_PUBLISH_VERSION: 'vv0.30.2-rc.1',
    }),
  ])

  const [onMergeRaw, onCommitRaw] = await Promise.all([
    readFile(path.join(REPO_ROOT, '.github/workflows/on-merge.yml'), 'utf8'),
    readFile(path.join(REPO_ROOT, '.github/workflows/on-commit.yml'), 'utf8'),
  ])
  onMergeWorkflow = parseWorkflowYaml(onMergeRaw)
  onCommitWorkflow = parseWorkflowYaml(onCommitRaw)

  await writeFile(
    path.join(OUTPUT_DIR, 'dry-run-traces.log'),
    formatTraces([
      ['stable-default', stableDefault],
      ['stable-v1.4.2', stableExplicitV],
      ['stable-0.30.1', stableExplicitPlain],
      ['stable-rejected-prerelease', stableRejectedPrerelease],
      ['stable-rejected-malformed', stableRejectedMalformed],
      ['rc-default', rcDefault],
      ['rc-v0.30.2-rc.4', rcExplicitV],
      ['rc-rejected-stable', rcRejectedStable],
      ['rc-rejected-malformed', rcRejectedMalformed],
    ]),
    'utf8',
  )
})

// Tests -----------------------------------------------------------------------
describe('given apps/difflab-web publish task in PREMISE_TEMPLATE_TEST=1 dry-run', () => {
  describe('when given a stable version (with or without leading v)', () => {
    it('then it derives exact SemVer, floating minor, floating major, and latest tags for both GHCR images', () => {
      // Arrange
      const vLines = extractDryRunLines(stableExplicitV.stdout, 'publish (dry-run):')
      const plainLines = extractDryRunLines(stableExplicitPlain.stdout, 'publish (dry-run):')

      // Act
      const vWeb = vLines.find((line) => line.includes('--target web'))
      const vRunner = vLines.find((line) => line.includes('--target sandbox-runner'))
      const plainWeb = plainLines.find((line) => line.includes('--target web'))
      const plainRunner = plainLines.find((line) => line.includes('--target sandbox-runner'))

      // Assert
      expect(stableExplicitV.exitCode).toBe(0)
      expect(stableExplicitPlain.exitCode).toBe(0)
      expect(vLines).toHaveLength(2)
      expect(plainLines).toHaveLength(2)
      expect(vWeb).toContain('--tag ghcr.io/difflab-io/difflab-web:1.4.2')
      expect(vWeb).toContain('--tag ghcr.io/difflab-io/difflab-web:1.4')
      expect(vWeb).toContain('--tag ghcr.io/difflab-io/difflab-web:1')
      expect(vWeb).toContain('--tag ghcr.io/difflab-io/difflab-web:latest')
      expect(vRunner).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:1.4.2')
      expect(vRunner).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:1.4')
      expect(vRunner).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:1')
      expect(vRunner).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:latest')
      expect(plainWeb).toContain('--tag ghcr.io/difflab-io/difflab-web:0.30.1')
      expect(plainWeb).toContain('--tag ghcr.io/difflab-io/difflab-web:0.30')
      expect(plainWeb).toContain('--tag ghcr.io/difflab-io/difflab-web:0')
      expect(plainRunner).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:0.30.1')
      expect(plainRunner).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:0.30')
      expect(plainRunner).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:0')
    })

    it('then it attaches standard OCI labels and multi-arch platforms without pushing', () => {
      // Arrange
      const lines = extractDryRunLines(stableExplicitV.stdout, 'publish (dry-run):')

      // Act & Assert
      for (const line of lines) {
        expect(line).toContain('--platform linux/amd64,linux/arm64')
        expect(line).toContain('--file apps/difflab-web/Dockerfile')
        expect(line).toContain('--build-arg PREMISE_PACKAGE_VERSION=1.4.2')
        expect(line).toContain(
          '--label org.opencontainers.image.source=https://github.com/difflab-io/difflab',
        )
        expect(line).toContain('--label org.opencontainers.image.licenses=Apache-2.0')
        expect(line).toContain('--label org.opencontainers.image.version=1.4.2')
        expect(line).toMatch(/--label org\.opencontainers\.image\.revision=[0-9a-f]{40}/)
        expect(line).toMatch(
          /--label org\.opencontainers\.image\.created=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/,
        )
      }
    })
  })

  it('when given no version under PREMISE_TEMPLATE_TEST=1, then it uses the default dry-run version and exits 0', () => {
    // Arrange & Act
    const lines = extractDryRunLines(stableDefault.stdout, 'publish (dry-run):')

    // Assert
    expect(stableDefault.exitCode).toBe(0)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('--tag ghcr.io/difflab-io/difflab-web:0.1.0')
    expect(lines[1]).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:0.1.0')
  })

  it('when given a prerelease or malformed version, then it exits nonzero without printing Buildx commands', () => {
    // Arrange & Act
    const preOut = `${stableRejectedPrerelease.stdout}\n${stableRejectedPrerelease.stderr}`
    const badOut = `${stableRejectedMalformed.stdout}\n${stableRejectedMalformed.stderr}`

    // Assert
    expect(stableRejectedPrerelease.exitCode).not.toBe(0)
    expect(preOut).toContain('publish requires a stable SemVer version')
    expect(preOut).not.toContain('docker buildx build')
    expect(stableRejectedMalformed.exitCode).not.toBe(0)
    expect(badOut).toContain('publish requires a stable SemVer version')
    expect(badOut).not.toContain('docker buildx build')
  })
})

describe('given apps/difflab-web publish:rc task in PREMISE_TEMPLATE_TEST=1 dry-run', () => {
  describe('when given a SemVer prerelease version (with or without leading v)', () => {
    it('then it derives prerelease and rc tags without moving latest or stable major/minor tags', () => {
      // Arrange
      const lines = extractDryRunLines(rcExplicitV.stdout, 'publish:rc (dry-run):')

      // Act
      const webLine = lines.find((line) => line.includes('--target web'))
      const runnerLine = lines.find((line) => line.includes('--target sandbox-runner'))

      // Assert
      expect(rcExplicitV.exitCode).toBe(0)
      expect(rcDefault.exitCode).toBe(0)
      expect(lines).toHaveLength(2)
      expect(webLine).toContain('--tag ghcr.io/difflab-io/difflab-web:0.30.2-rc.4')
      expect(webLine).toContain('--tag ghcr.io/difflab-io/difflab-web:rc')
      expect(webLine).not.toContain(':latest')
      expect(webLine).not.toContain(':0.30 ')
      expect(webLine).not.toContain(':0 ')
      expect(runnerLine).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:0.30.2-rc.4')
      expect(runnerLine).toContain('--tag ghcr.io/difflab-io/difflab-sandbox-runner:rc')
      expect(runnerLine).not.toContain(':latest')
    })

    it('then it attaches standard OCI labels and multi-arch platforms without pushing', () => {
      // Arrange
      const lines = extractDryRunLines(rcExplicitV.stdout, 'publish:rc (dry-run):')

      // Act & Assert
      for (const line of lines) {
        expect(line).toContain('--platform linux/amd64,linux/arm64')
        expect(line).toContain('--file apps/difflab-web/Dockerfile')
        expect(line).toContain('--build-arg PREMISE_PACKAGE_VERSION=0.30.2-rc.4')
        expect(line).toContain(
          '--label org.opencontainers.image.source=https://github.com/difflab-io/difflab',
        )
        expect(line).toContain('--label org.opencontainers.image.licenses=Apache-2.0')
        expect(line).toContain('--label org.opencontainers.image.version=0.30.2-rc.4')
      }
    })
  })

  it('when given a stable or malformed version, then it exits nonzero without printing Buildx commands', () => {
    // Arrange & Act
    const stableOut = `${rcRejectedStable.stdout}\n${rcRejectedStable.stderr}`
    const badOut = `${rcRejectedMalformed.stdout}\n${rcRejectedMalformed.stderr}`

    // Assert
    expect(rcRejectedStable.exitCode).not.toBe(0)
    expect(stableOut).toContain('publish:rc requires a SemVer prerelease version')
    expect(stableOut).not.toContain('docker buildx build')
    expect(rcRejectedMalformed.exitCode).not.toBe(0)
    expect(badOut).toContain('publish:rc requires a SemVer prerelease version')
    expect(badOut).not.toContain('docker buildx build')
  })
})

describe('given GitHub Actions release workflows (on-merge.yml and on-commit.yml)', () => {
  it('when inspected, then on-merge publish-containers restricts push to push events with packages: write and GHCR login', () => {
    // Arrange
    const job = onMergeWorkflow.jobs?.['publish-containers']

    // Act
    const steps = job?.steps ?? []
    const loginStep = steps.find((step) => step.uses?.startsWith('docker/login-action'))
    const publishStep = steps.find((step) => step.run?.includes('//apps/difflab-web:publish'))

    // Assert
    expect(job).toBeDefined()
    expect(job?.needs).toEqual(['plan', 'single', 'matrix', 'publish-release'])
    expect(job?.if).toContain("github.event_name == 'push'")
    expect(job?.if).toContain("needs.publish-release.result == 'success'")
    expect(job?.permissions).toEqual({ contents: 'read', packages: 'write' })
    expect(steps.some((step) => step.uses?.startsWith('docker/setup-qemu-action'))).toBe(true)
    expect(steps.some((step) => step.uses?.startsWith('docker/setup-buildx-action'))).toBe(true)
    expect(loginStep?.with?.registry).toBe('ghcr.io')
    expect(publishStep?.env?.PREMISE_PUBLISH_VERSION).toBe('${{ needs.plan.outputs.version }}')
    expect(publishStep?.run).toBe('mise run //apps/difflab-web:publish')
  })

  it('when inspected, then on-commit gates publish-containers on publish_rc == true so pull requests never push', () => {
    // Arrange
    const planJob = onCommitWorkflow.jobs?.plan
    const job = onCommitWorkflow.jobs?.['publish-containers']

    // Act
    const steps = job?.steps ?? []
    const loginStep = steps.find((step) => step.uses?.startsWith('docker/login-action'))
    const publishStep = steps.find((step) => step.run?.includes('//apps/difflab-web:publish:rc'))

    // Assert
    expect(planJob?.outputs?.publish_rc).toBe('${{ steps.plan.outputs.should_publish_rc }}')
    expect(job).toBeDefined()
    expect(job?.needs).toEqual(['plan', 'single', 'matrix', 'publish-release'])
    expect(job?.if).toContain("github.event_name == 'push'")
    expect(job?.if).toContain("needs.plan.outputs.publish_rc == 'true'")
    expect(job?.if).toContain("needs.publish-release.result == 'success'")
    expect(job?.permissions).toEqual({ contents: 'read', packages: 'write' })
    expect(steps.some((step) => step.uses?.startsWith('docker/setup-qemu-action'))).toBe(true)
    expect(steps.some((step) => step.uses?.startsWith('docker/setup-buildx-action'))).toBe(true)
    expect(loginStep?.with?.registry).toBe('ghcr.io')
    expect(publishStep?.env?.PREMISE_PUBLISH_VERSION).toBe('${{ needs.plan.outputs.version }}')
    expect(publishStep?.run).toBe('mise run //apps/difflab-web:publish:rc')
  })
})

// Helpers ---------------------------------------------------------------------
async function runMiseTask(
  task: 'publish' | 'publish:rc',
  overrides: Record<string, string>,
): Promise<CommandTrace> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      key !== 'PREMISE_PUBLISH_VERSION' &&
      key !== 'PREMISE_TEMPLATE_TEST'
    ) {
      env[key] = value
    }
  }
  Object.assign(env, overrides)

  const taskRef = `//apps/difflab-web:${task}`
  const proc = Bun.spawn(['mise', 'run', taskRef], {
    cwd: REPO_ROOT,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  const envPrefix = Object.entries(overrides)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ')
  return {
    command: `${envPrefix} mise run ${taskRef}`.trim(),
    exitCode,
    stdout,
    stderr,
  }
}

function extractDryRunLines(output: string, prefix: string): string[] {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(prefix))
}

function parseWorkflowYaml(source: string): WorkflowDoc {
  return Bun.YAML.parse(source) as WorkflowDoc
}

function formatTraces(entries: Array<[string, CommandTrace]>): string {
  return entries
    .map(([label, trace]) => {
      const badge = trace.exitCode === 0 ? '🟢 exit_code: 0' : `🔴 exit_code: ${trace.exitCode}`
      const combined = [trace.stdout.trim(), trace.stderr.trim()].filter(Boolean).join('\n')
      return `=== ${label} ===\n$ ${trace.command}\n${badge}\n${combined}\n`
    })
    .join('\n')
}
