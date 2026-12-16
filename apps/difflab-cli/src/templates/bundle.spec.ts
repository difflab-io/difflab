import { describe, expect, it } from 'bun:test'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)

// Tests -----------------------------------------------------------------------
describe('given a built @difflab/difflab-cli package', () => {
  describe('when packed with npm pack --dry-run', () => {
    it('then dist/index.js embeds templates from difflab-templates without shipping raw template files', async () => {
      // Arrange
      const packageRoot = join(import.meta.dir, '..', '..')

      // Act
      const pkgVersion = JSON.stringify(process.env.PREMISE_PUBLISH_VERSION ?? '0.1.0')
      await execFileAsync(
        'bun',
        [
          'build',
          'src/index.ts',
          '--outdir',
          'dist',
          '--target',
          'bun',
          '--define',
          `process.env.PREMISE_PACKAGE_VERSION=${pkgVersion}`,
        ],
        { cwd: packageRoot },
      )
      const { stdout } = await execFileAsync('npm', ['pack', '--json', '--dry-run'], {
        cwd: packageRoot,
      })
      const packageContents = JSON.parse(stdout)[0].files.map(({ path }: { path: string }) => path)
      const built = await readFile(join(packageRoot, 'dist/index.js'), 'utf8')

      // Assert
      expect(packageContents).not.toContain('templates/spec-driven-plan.md')
      expect(packageContents).not.toContain('templates/code-review-rubric.yaml')
      expect(packageContents).toContain('dist/index.js')
      expect(built).toContain('Reusable global Agent Skill flow definition')
      expect(built).toContain('Definition SHA-256')
      expect(built).toContain('Source-grounded technical exploration summary')
      expect(built).toContain('maintainability.complexity')
    }, 30_000)
  })
})
