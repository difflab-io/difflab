import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { resolveDifflabPaths } from 'difflab-config'
import { createTempDirectory, expectFailureWith } from 'utils/testx'
import { parse, stringify } from 'yaml'
import {
  DifflabTemplateError,
  TemplateDestinationExistsError,
  TemplateService,
  UnknownTemplateError,
} from './service.js'
import { embeddedSource } from './source.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const userPaths = (targetHome: string) => resolveDifflabPaths(targetHome)

let directory: Awaited<ReturnType<typeof createTempDirectory>>
let home: string
let bundle: string
let cwd: string
let service: TemplateService

beforeEach(async () => {
  directory = await createTempDirectory('difflab-templates-')
  home = join(directory.path, 'home')
  bundle = join(directory.path, 'bundle')
  cwd = join(directory.path, 'work')
  await mkdir(home)
  await mkdir(cwd)
  await cp(join(import.meta.dir, '..', 'templates'), bundle, { recursive: true })
  service = new TemplateService({
    home,
    source: {
      ...embeddedSource,
      read: (asset) => readFile(join(bundle, asset), 'utf8'),
    },
  })
})

// Tests -----------------------------------------------------------------------
describe('TemplateService', () => {
  describe('given a fresh home directory', () => {
    it('when listing templates, then every bundled template and example is installed and returned', async () => {
      // Act
      const names = (await service.listTemplates()).map(({ name }) => name)

      // Assert
      expect(names).toEqual(
        expect.arrayContaining([
          'spec-driven-plan',
          'software-architecture-design',
          'architecture-decision-record',
          'product-requirements-document',
          'agents',
          'code-review',
          'code-review-rubric',
          'planning-intent',
          'ui-component-architecture',
          'pull-request-description',
          'flow-definition',
          'flow-instance',
          'exploration-summary',
          'exploration-research',
          'exploration-proposal',
          'poc-readme',
          'hook-definition',
          'task',
          'blame-report',
          'root-cause',
          'imported-flow',
          'imported-artifact',
          'verification-report',
        ]),
      )
      const bundledExamples = embeddedSource.assets.filter((asset) => asset.startsWith('examples/'))
      expect(await readdir(join(home, '.difflab/templates/examples'))).toHaveLength(
        bundledExamples.length,
      )
      expect(
        await readFile(join(home, '.difflab/templates/spec-driven-plan.md'), 'utf8'),
      ).toContain('## Intent')
      expect(await readFile(join(home, '.difflab/templates/code-review.md'), 'utf8')).toContain(
        '## Change Requests',
      )
    })

    it('when inspecting templates before and after installation, then missing and outdated assets are accurately reported', async () => {
      // Act
      const before = await service.inspectTemplates()
      await service.listTemplates()
      await writeFile(join(home, '.difflab/templates/spec-driven-plan.md'), '# Customized\n')
      const after = await service.inspectTemplates()

      // Assert
      expect(before.missing).toHaveLength(before.total)
      expect(before.outdated).toEqual([])
      expect(after.missing).toEqual([])
      expect(after.outdated).toEqual(['spec-driven-plan.md'])
    })

    it('when scaffolding with a custom source, then the custom template content is written', async () => {
      // Arrange
      await writeFile(join(bundle, 'custom-template.md'), '# Custom template\n')
      const customService = new TemplateService({
        home,
        source: {
          ...embeddedSource,
          catalog: [{ name: 'custom-template', description: 'Custom template' }],
          assets: ['custom-template.md'],
          read: (asset) => readFile(join(bundle, asset), 'utf8'),
        },
      })

      // Act
      const listed = await customService.listTemplates()
      const file = await customService.scaffoldFromTemplate(
        'custom-template',
        cwd,
        '.',
        'custom.md',
      )

      // Assert
      expect(listed).toEqual([{ name: 'custom-template', description: 'Custom template' }])
      expect(await readFile(file, 'utf8')).toBe('# Custom template\n')
    })

    it('when scaffolding with default embedded templates, then the bundled content is written', async () => {
      // Arrange
      const defaultService = new TemplateService({ home })

      // Act
      const file = await defaultService.scaffoldFromTemplate(
        'spec-driven-plan',
        cwd,
        '.',
        'PLAN.md',
      )

      // Assert
      expect(await readFile(file, 'utf8')).toContain('## Intent')
    })
  })

  describe('given installed templates with user customizations', () => {
    it('when scaffolding a customized markdown template, then customizations are preserved and existing targets fail with TemplateDestinationExistsError', async () => {
      // Arrange
      await service.listTemplates()
      await writeFile(
        join(home, '.difflab/templates/spec-driven-plan.md'),
        '# My customized plan\n',
      )

      // Act
      const file = await service.scaffoldFromTemplate(
        'spec-driven-plan',
        cwd,
        'nested/deep',
        'my-plan.md',
      )

      // Assert
      expect(file).toBe(await realpath(join(cwd, 'nested/deep/my-plan.md')))
      expect(await readFile(file, 'utf8')).toBe('# My customized plan\n')
      await expect(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, 'nested/deep', 'my-plan.md'),
      ).rejects.toBeInstanceOf(TemplateDestinationExistsError)
      expect(await readFile(file, 'utf8')).toBe('# My customized plan\n')
      await service.listTemplates()
      expect(await readFile(join(home, '.difflab/templates/spec-driven-plan.md'), 'utf8')).toBe(
        '# My customized plan\n',
      )
    })

    it('when scaffolding a customized YAML rubric in an initialized store, then customizations are preserved without overwriting', async () => {
      // Arrange
      await configureGitRepo(cwd)
      const store = join(userPaths(home).workspaces, 'DIFFLAB', 'github.com--example--repo')
      await mkdir(store, { recursive: true })
      await symlink(store, join(cwd, '.difflab'))
      const catalog = await service.listTemplates()
      const installed = join(home, '.difflab/templates/code-review-rubric.yaml')
      const rubric = parse(await readFile(installed, 'utf8'))
      rubric.worker_defaults = { model: 'opus', reasoning_effort: 'low' }
      rubric.sections[0].worker = { reasoning_effort: 'high' }
      rubric.sections[0].criteria[0].issue = 'Project-specific intent requirement.'
      const customized = stringify(rubric)
      await writeFile(installed, customized)

      // Act
      const report = await service.scaffoldFromTemplate(
        'code-review',
        cwd,
        '.difflab/reviews/261026-example',
        'REVIEW.md',
      )
      const file = await service.scaffoldFromTemplate(
        'code-review-rubric',
        cwd,
        '.difflab/reviews/261026-example',
        'rubric.yaml',
      )
      await service.listTemplates()

      // Assert
      expect(await readFile(report, 'utf8')).toContain('## Overall Assessment')
      expect(catalog).toContainEqual(
        expect.objectContaining({ name: 'code-review-rubric', asset: 'code-review-rubric.yaml' }),
      )
      expect(file).toBe(await realpath(join(store, 'reviews/261026-example/rubric.yaml')))
      expect(await readFile(file, 'utf8')).toBe(customized)
      expect(await readFile(installed, 'utf8')).toBe(customized)
      expect(parse(await readFile(file, 'utf8')).sections[0].criteria[0].results).toEqual([])
      await expectFailureWith(
        service.scaffoldFromTemplate(
          'code-review-rubric',
          cwd,
          '.difflab/reviews/261026-example',
          'rubric.yaml',
        ),
        'Destination already exists',
      )
    })

    it('when newly bundled assets are missing on disk, then listing restores missing assets without overwriting customizations', async () => {
      // Arrange
      await service.listTemplates()
      const installed = join(home, '.difflab/templates/examples/plan-migration.md')
      await rm(installed)
      await writeFile(join(home, '.difflab/templates/spec-driven-plan.md'), '# My plan\n')

      // Act
      await service.listTemplates()

      // Assert
      expect(await readFile(installed, 'utf8')).toContain('# Move activity history')
      expect(await readFile(join(home, '.difflab/templates/spec-driven-plan.md'), 'utf8')).toBe(
        '# My plan\n',
      )
    })
  })

  describe('given an initialized git repository with a valid .difflab store link', () => {
    it('when scaffolding under .difflab/, then files resolve inside the verified workspace store and reject escaped links', async () => {
      // Arrange
      await configureGitRepo(cwd)
      const store = join(userPaths(home).workspaces, 'DIFFLAB', 'github.com--example--repo')
      await mkdir(store, { recursive: true })
      await symlink(store, join(cwd, '.difflab'))

      // Act
      const file = await service.scaffoldFromTemplate(
        'spec-driven-plan',
        cwd,
        '.difflab/plans/261005-example',
        'PLAN.md',
      )

      // Assert
      expect(file).toBe(await realpath(join(store, 'plans', '261005-example', 'PLAN.md')))
      expect(await readFile(file, 'utf8')).toContain('## Phases')
      await symlink(bundle, join(store, 'outside'))
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, '.difflab/outside', 'escape.md'),
        'Symlink paths are not allowed',
      )
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, '.difflab/../', 'escape.md'),
        'parent traversal',
      )
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', '.', '.difflab/plans', 'PLAN.md'),
        'cwd must be an absolute path',
      )
    })

    it('when scaffolding global flow definitions and repository-local instances across two repos, then stores remain isolated', async () => {
      // Arrange
      const second = join(directory.path, 'second-repo')
      await mkdir(second)
      for (const [root, slug] of [
        [cwd, 'repo'],
        [second, 'second'],
      ] as const) {
        await configureGitRepo(root, `https://github.com/example/${slug}.git`)
        const store = join(userPaths(home).workspaces, 'DIFFLAB', `github.com--example--${slug}`)
        await mkdir(store, { recursive: true })
        await symlink(store, join(root, '.difflab'))
      }

      // Act
      const definition = await service.scaffoldFromTemplate(
        'flow-definition',
        join(home, '.difflab'),
        'flows',
        'shared.md',
      )
      const first = await service.scaffoldFromTemplate(
        'flow-instance',
        cwd,
        '.difflab/flows/261005-shared',
        'FLOW.md',
      )
      const other = await service.scaffoldFromTemplate(
        'flow-instance',
        second,
        '.difflab/flows/261005-shared',
        'FLOW.md',
      )

      // Assert
      expect(first).not.toBe(other)
      expect(await readFile(definition, 'utf8')).toContain('## Steps')
      expect(await readFile(first, 'utf8')).toBe(await readFile(other, 'utf8'))
      await expectFailureWith(
        service.scaffoldFromTemplate(
          'flow-definition',
          join(home, '.difflab'),
          'flows',
          'shared.md',
        ),
        'already exists',
      )
    })

    it('when .difflab points outside or to another project store, then scaffolding rejects without writing', async () => {
      // Arrange
      await configureGitRepo(cwd)
      const projects = userPaths(home).workspaces
      const expected = join(projects, 'DIFFLAB', 'github.com--example--repo')
      const unrelated = join(projects, 'OTHER', 'github.com--example--other')
      await mkdir(expected, { recursive: true })
      await mkdir(unrelated, { recursive: true })
      await symlink(unrelated, join(cwd, '.difflab'))

      // Act / Assert
      await expectFailureWith(
        service.scaffoldFromTemplate('code-review', cwd, '.difflab/reviews', 'REVIEW.md'),
        'links elsewhere',
      )
      await expectFailureWith(readFile(join(unrelated, 'reviews', 'REVIEW.md')), 'ENOENT')
    })
  })

  describe('given invalid names, paths, symlinks, or corrupt sources', () => {
    it('when requesting an unknown template, then UnknownTemplateError is thrown without creating files', async () => {
      // Act / Assert
      const error = await service
        .scaffoldFromTemplate('../spec-driven-plan', cwd, '.', 'output.md')
        .catch((err) => err)
      expect(error).toBeInstanceOf(UnknownTemplateError)
      expect(error).toBeInstanceOf(DifflabTemplateError)
      await expectFailureWith(readFile(join(cwd, 'output.md')), 'ENOENT')
    })

    it('when the source asset is missing, empty, or symlinked on disk, then scaffolding rejects cleanly', async () => {
      // Missing source
      await rm(join(bundle, 'spec-driven-plan.md'))
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, '.', 'output.md'),
        'Cannot read template asset',
      )

      // Empty source
      await writeFile(join(bundle, 'spec-driven-plan.md'), '  \n')
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, '.', 'output.md'),
        'Template is empty',
      )

      // Restore source and test symlinked / corrupt installed template
      await writeFile(join(bundle, 'spec-driven-plan.md'), '# Restored\n')
      await service.listTemplates()
      const installedAdr = join(home, '.difflab/templates/architecture-decision-record.md')
      await rm(installedAdr)
      await symlink(join(bundle, 'architecture-decision-record.md'), installedAdr)
      await expectFailureWith(
        service.scaffoldFromTemplate('architecture-decision-record', cwd, '.', 'output.md'),
        'Symlink paths are not allowed',
      )

      await writeFile(join(home, '.difflab/templates/spec-driven-plan.md'), '')
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, '.', 'PLAN.md'),
        'Template is empty',
      )
      await expectFailureWith(readFile(join(cwd, 'PLAN.md')), 'ENOENT')
    })

    it('when path or filename is unsafe, then scaffolding rejects without writing', async () => {
      // Act / Assert
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, '../', 'escape.md'),
        'parent traversal',
      )
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, '/tmp', 'escape.md'),
        'relative directory',
      )
      for (const filename of ['../escape.md', 'nested/file.md', '..', '']) {
        await expectFailureWith(
          service.scaffoldFromTemplate('spec-driven-plan', cwd, '.', filename),
          'filename must be a single',
        )
      }
      await symlink(home, join(cwd, 'link'))
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', cwd, 'link', 'escape.md'),
        'Symlink paths are not allowed',
      )
      await expectFailureWith(
        service.scaffoldFromTemplate('spec-driven-plan', join(cwd, 'missing'), '.', 'file.md'),
        'ENOENT',
      )
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await directory.cleanup()
})

// Helpers ---------------------------------------------------------------------
async function configureGitRepo(
  root: string,
  originUrl = 'https://github.com/example/repo.git',
): Promise<void> {
  await execFileAsync('git', ['init', '-q'], { cwd: root })
  await execFileAsync('git', ['remote', 'add', 'origin', originUrl], { cwd: root })
  await writeFile(join(root, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: DIFFLAB\n')
}
