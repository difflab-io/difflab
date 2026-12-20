import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { lstatOrNull } from 'utils/fsx'
import {
  CLI_DIST_ENTRYPOINT,
  createE2EContext,
  type E2ETestContext,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('cli', 'templates', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('when running template commands', () => {
  it('templates list should exit 0 without creating local.sqlite and install all built-in templates', async () => {
    // Arrange
    const ctx = await openContext('templates-list--exit-0-without-db-and-install-templates')
    const templatesDir = join(ctx.difflabHome, 'templates')
    const beforeTree = await renderPrettyTree(templatesDir, '$DIFFLAB_HOME/templates')

    // Act
    const result = await ctx.runCli(['templates', 'list'])
    const afterTree = await renderPrettyTree(templatesDir, '$DIFFLAB_HOME/templates')
    await writeFile(
      join(ctx.rootDir, 'verification-trace.txt'),
      [
        '=== 1. Before ===',
        `Location: ${templatesDir}`,
        beforeTree,
        '',
        '=== 2. Action: difflab templates list ===',
        formatExitBadge(result.exitCode),
        result.stdout.trimEnd(),
        '',
        '=== 3. After ===',
        `Location: ${templatesDir}`,
        afterTree,
        '',
      ].join('\n'),
      'utf8',
    )

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('spec-driven-plan —')
    expect(result.stdout).toContain('software-architecture-design —')
    expect(result.stdout).toContain('flow-instance —')
    expect(result.stdout).toContain('verification-report —')
    expect(result.stdout).toContain('regression-report —')
    expect(await lstatOrNull(join(ctx.difflabHome, 'local.sqlite'))).toBeNull()
    expect(await lstatOrNull(join(templatesDir, 'spec-driven-plan.md'))).not.toBeNull()
    expect(await lstatOrNull(join(templatesDir, 'verification-report.md'))).not.toBeNull()
    expect(await lstatOrNull(join(templatesDir, 'regression-report.md'))).not.toBeNull()
    expect(
      await lstatOrNull(join(templatesDir, 'examples', 'verification-phase.md')),
    ).not.toBeNull()
    expect(await lstatOrNull(join(templatesDir, 'examples', 'regression-pr.md'))).not.toBeNull()
    expect(await lstatOrNull(join(templatesDir, 'examples', 'pull-request-ui.md'))).not.toBeNull()
  })

  it('built dist/index.js should list and install bundled templates from difflab-templates', async () => {
    // Arrange
    const ctx = await openContext('templates-list--built-dist-installs-bundled-templates')

    // Act
    const result = await ctx.runCli(['templates', 'list'], {
      entrypoint: CLI_DIST_ENTRYPOINT,
    })

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('spec-driven-plan —')
    expect(result.stdout).toContain('flow-instance —')
    expect(result.stdout).toContain('verification-report —')
    expect(result.stdout).toContain('regression-report —')
    expect(
      await lstatOrNull(join(ctx.difflabHome, 'templates', 'spec-driven-plan.md')),
    ).not.toBeNull()
    expect(
      await lstatOrNull(join(ctx.difflabHome, 'templates', 'code-review-rubric.yaml')),
    ).not.toBeNull()
    expect(
      await lstatOrNull(join(ctx.difflabHome, 'templates', 'verification-report.md')),
    ).not.toBeNull()
    expect(
      await lstatOrNull(join(ctx.difflabHome, 'templates', 'regression-report.md')),
    ).not.toBeNull()
  })

  it('templates scaffold should write an inspectable document given a valid template and new destination', async () => {
    // Arrange
    const ctx = await openContext('templates-scaffold--write-inspectable-document')

    // Act
    const result = await ctx.runCli([
      'templates',
      'scaffold',
      'spec-driven-plan',
      'docs/plans',
      'PLAN.md',
      '--cwd',
      ctx.workspaceDir,
    ])

    // Assert
    expect(result.exitCode).toBe(0)
    const targetFile = join(ctx.workspaceDir, 'docs', 'plans', 'PLAN.md')
    expect(result.stdout.trim()).toContain(join('docs', 'plans', 'PLAN.md'))
    expect(await readFile(targetFile, 'utf8')).toContain('## Intent')
  })

  it('templates scaffold should write a verification report into evidence/phase-1-evidence.md without overwriting existing reports', async () => {
    // Arrange
    const ctx = await openContext('templates-scaffold--verification-report-evidence')
    const planDir = join(ctx.workspaceDir, 'plans', '261220-demo')
    const targetFile = join(planDir, 'evidence', 'phase-1-evidence.md')
    const beforeTree = await renderPrettyTree(planDir, '$WORKSPACE/plans/261220-demo')

    // Act
    const createResult = await ctx.runCli([
      'templates',
      'scaffold',
      'verification-report',
      'plans/261220-demo/evidence',
      'phase-1-evidence.md',
      '--cwd',
      ctx.workspaceDir,
    ])
    const afterCreateTree = await renderPrettyTree(planDir, '$WORKSPACE/plans/261220-demo')
    const createdContent = await readFile(targetFile, 'utf8')
    const overwriteResult = await ctx.runCli([
      'templates',
      'scaffold',
      'verification-report',
      'plans/261220-demo/evidence',
      'phase-1-evidence.md',
      '--cwd',
      ctx.workspaceDir,
    ])
    const afterOverwriteTree = await renderPrettyTree(planDir, '$WORKSPACE/plans/261220-demo')
    await writeFile(
      join(ctx.rootDir, 'verification-trace.txt'),
      [
        '=== 1. Before scaffolding ===',
        `Location: ${planDir}`,
        beforeTree,
        '',
        '=== 2. Action: scaffold new verification-report ===',
        '$ difflab templates scaffold verification-report plans/261220-demo/evidence phase-1-evidence.md',
        formatExitBadge(createResult.exitCode),
        `stdout: ${createResult.stdout.trim()}`,
        '',
        '=== 3. After initial scaffold ===',
        `Location: ${planDir}`,
        afterCreateTree,
        '',
        '--- File preview (phase-1-evidence.md) ---',
        createdContent.trimEnd(),
        '',
        '=== 4. Action: re-run scaffold on existing destination (must refuse overwrite) ===',
        '$ difflab templates scaffold verification-report plans/261220-demo/evidence phase-1-evidence.md',
        formatExitBadge(overwriteResult.exitCode),
        `stderr: ${overwriteResult.stderr.trim()}`,
        '',
        '=== 5. After rejected overwrite (tree unchanged) ===',
        `Location: ${planDir}`,
        afterOverwriteTree,
        '',
      ].join('\n'),
      'utf8',
    )

    // Assert
    expect(createResult.exitCode).toBe(0)
    expect(overwriteResult.exitCode).toBe(1)
    expect(overwriteResult.stderr).toContain('already exists')
    expect(createdContent).toContain('## Evidence')
    expect(createdContent).toContain('## Verdict')
    expect(await readFile(targetFile, 'utf8')).toBe(createdContent)
  })

  it('templates scaffold should exit 1 without overwriting given an existing destination file', async () => {
    // Arrange
    const ctx = await openContext('templates-scaffold--exit-1-without-overwriting-existing-file')
    const existingPath = join(ctx.workspaceDir, 'PLAN.md')
    await writeFile(existingPath, '# Handcrafted Plan\n', 'utf8')

    // Act
    const result = await ctx.runCli([
      'templates',
      'scaffold',
      'spec-driven-plan',
      '.',
      'PLAN.md',
      '--cwd',
      ctx.workspaceDir,
    ])

    // Assert
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('already exists')
    expect(await readFile(existingPath, 'utf8')).toBe('# Handcrafted Plan\n')
  })

  it('templates scaffold should exit 1 without creating a file given an unknown template or parent-traversal path', async () => {
    // Arrange
    const ctx = await openContext('templates-scaffold--exit-1-given-unknown-or-traversal')

    // Act
    const unknownResult = await ctx.runCli([
      'templates',
      'scaffold',
      'nonexistent-template',
      '.',
      'out.md',
      '--cwd',
      ctx.workspaceDir,
    ])
    const traversalResult = await ctx.runCli([
      'templates',
      'scaffold',
      'spec-driven-plan',
      '../outside',
      'escape.md',
      '--cwd',
      ctx.workspaceDir,
    ])

    // Assert
    expect(unknownResult.exitCode).toBe(1)
    expect(unknownResult.stderr).toContain('Unknown template')
    expect(traversalResult.exitCode).toBe(1)
    expect(traversalResult.stderr).toContain('parent traversal')
    expect(await lstatOrNull(join(ctx.workspaceDir, 'out.md'))).toBeNull()
    expect(await lstatOrNull(join(ctx.rootDir, 'outside', 'escape.md'))).toBeNull()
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
function formatExitBadge(exitCode: number): string {
  return `${exitCode === 0 ? '🟢' : '🔴'} exit_code: ${exitCode}`
}

async function renderPrettyTree(rootDir: string, label: string): Promise<string> {
  const stat = await lstatOrNull(rootDir)
  if (!stat) return `${label}/ (does not exist)`
  const lines = [`${label}/`]
  await appendTreeEntries(rootDir, '', lines)
  return lines.join('\n')
}

async function appendTreeEntries(dir: string, prefix: string, lines: string[]): Promise<void> {
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (!entry) continue
    const isLast = index === entries.length - 1
    const connector = isLast ? '└── ' : '├── '
    const suffix = entry.isDirectory() ? '/' : ''
    lines.push(`${prefix}${connector}${entry.name}${suffix}`)
    if (entry.isDirectory()) {
      await appendTreeEntries(join(dir, entry.name), `${prefix}${isLast ? '    ' : '│   '}`, lines)
    }
  }
}
