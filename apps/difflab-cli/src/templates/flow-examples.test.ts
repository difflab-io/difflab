import { describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendProgressLog } from '../logs/store.js'
import { BUNDLED_DEFAULT_FLOWS, DEFAULT_FLOW_NAMES } from 'difflab-templates/flows'
import { embeddedSource } from 'difflab-templates/source'

// Types -----------------------------------------------------------------------
type Step = {
  id: string
  when: string
  unless: string
  handler: string
  requires: string
  receives: string
  instructions: string
  produces: string
}

// Tests -----------------------------------------------------------------------
describe('given bundled autospec, autoreview, and autoaddress flow definitions', () => {
  test('when validating autospec, then review and address steps are decoupled into separate dispatch handoffs', async () => {
    // Arrange
    const definition = await readExample('autospec')
    expect(BUNDLED_DEFAULT_FLOWS.autospec.trim()).toBe(definition.trim())
    const local = selectSteps(definition, new Set(['--local']))
    const remote = selectSteps(definition, new Set(['--remote-review']))

    // Act / Assert
    expect(local.map((s) => s.id)).toEqual(['draft-plan', 'implement', 'dispatch-autoreview-local'])
    expect(local.every((step) => step.requires !== 'remote-review')).toBe(true)
    expect(local.some((step) => step.handler.startsWith('flow dispatch autoreview'))).toBe(true)
    expect(local.some((step) => step.handler.startsWith('review '))).toBe(false)

    expect(remote.map((s) => s.id)).toEqual([
      'draft-plan',
      'implement',
      'dispatch-autoreview-remote',
      'dispatch-autoaddress-remote',
    ])
    expect(remote.some((step) => step.handler.startsWith('flow dispatch autoreview'))).toBe(true)
    expect(remote.some((step) => step.handler.startsWith('flow dispatch autoaddress'))).toBe(true)
    expect(remote.some((step) => step.handler.startsWith('review '))).toBe(false)
    expect(() => selectSteps(definition, new Set(['--local', '--remote-review']))).toThrow(
      'contradictory',
    )
    expect(() => selectSteps(definition, new Set(['--surprise']))).toThrow('Unknown flag')
  })

  test.each(['autoreview', 'autoaddress'] as const)(
    'when validating %s, then each flow validates independently for local and remote flags and matches bundled CLI asset',
    async (name) => {
      // Arrange
      const definition = await readExample(name)
      expect(BUNDLED_DEFAULT_FLOWS[name].trim()).toBe(definition.trim())
      const local = selectSteps(definition, new Set(['--local']))
      const remote = selectSteps(definition, new Set(['--remote-review']))

      // Act / Assert
      expect(local.length).toBeGreaterThan(0)
      expect(remote.length).toBeGreaterThan(0)
      expect(local.every((step) => step.requires !== 'remote-review')).toBe(true)
      expect(local.some((step) => /merge|push/.test(step.handler))).toBe(false)

      if (name === 'autoreview') {
        expect(local.some((step) => step.handler === 'review new --local')).toBe(true)
        expect(remote.some((step) => step.handler === 'pr draft')).toBe(true)
        expect(remote.some((step) => step.handler === 'review new')).toBe(true)
        expect(remote.some((step) => step.handler.includes('address'))).toBe(false)
      }
      if (name === 'autoaddress') {
        expect(local.some((step) => step.handler === 'review address --local')).toBe(true)
        expect(remote.some((step) => step.handler === 'review address')).toBe(true)
        expect(remote.some((step) => step.handler === 'pr publish')).toBe(true)
        expect(remote.some((step) => step.handler === 'review new')).toBe(false)
      }

      expect(() => selectSteps(definition, new Set(['--local', '--remote-review']))).toThrow(
        'contradictory',
      )
      expect(() => selectSteps(definition, new Set(['--surprise']))).toThrow('Unknown flag')
      expect(() => selectSteps(definition, new Set(['--commit', '--local']))).not.toThrow()
      for (const steps of [local, remote]) {
        for (const [index, step] of steps.entries()) {
          for (const match of step.receives.matchAll(/\{\{steps\.([\w-]+)\.([\w-]+)\}\}/g)) {
            expect(
              steps
                .slice(0, index)
                .some((previous) => previous.id === match[1] && previous.produces === match[2]),
            ).toBe(true)
          }
        }
      }
    },
  )

  test.each(['autospec', 'autoreview', 'autoaddress'])(
    '%s freezes only the chosen branch and resumes unchecked work',
    async (name) => {
      // Arrange
      const directory = await realpath(await mkdtemp(join(tmpdir(), 'flow-scenario-')))
      try {
        const definition = await readExample(name)
        const selected = selectSteps(definition, new Set(['--local', '--commit']))
        const asset = await embeddedSource.read('flow-instance.md')
        const file = join(directory, 'FLOW.md')
        const checklist = selected
          .map(
            (step, index) =>
              `- [ ] ${index + 1}. ${step.id} — ${step.handler}\n  - Requires: ${step.requires}\n  - Instructions: ${step.instructions}\n  - Receives: ${step.receives.replaceAll('{{input}}', 'Example change').replaceAll(/\{\{steps\.([\w-]+)\.([\w-]+)\}\}/g, 'pending handoff $1.$2')}\n  - Expected output: ${step.produces}\n  - Result/handoff: pending`,
          )
          .join('\n')
        const snapshot = asset
          .replace(/## Steps\n\n[\s\S]*?\n## Blocker/, `## Steps\n\n${checklist}\n\n## Blocker`)
          .replace('{{name}}', name)
          .replace('{{absolute-definition-path}}', join(directory, 'definition.md'))
          .replace('{{definition-sha256}}', 'fixture-sha256')
          .replace('{{absolute-repository-root}}', directory)
          .replace('{{run-id}}', `261005-${name}`)
          .replace('{{input}}', 'Example change')
          .replace('{{flags-and-capabilities}}', '--local and --commit; local only')
          .replace(
            '{{omitted-step-ids-and-reasons-only-no-instructions}}',
            'Remote branch omitted by --local.',
          )
        await writeFile(file, snapshot)
        await appendProgressLog(join(directory, 'logs.txt'), 'Step 1 started: first')

        // Act
        const editedDefinition = definition.replace('## Intent', '## Revised intent')
        await writeFile(join(directory, 'definition.md'), editedDefinition)
        await expect(
          appendProgressLog(join(directory, 'missing/logs.txt'), 'Step 1 complete: first'),
        ).rejects.toThrow()
        const resumed = await readFile(file, 'utf8')

        // Assert
        expect(resumed).toBe(snapshot)
        expect(resumed).toContain(`- [ ] 1. ${selected[0].id}`)
        expect(resumed).not.toContain('{{steps.')
        expect(resumed).not.toContain('merge —')
        expect(selected.some((step) => step.requires === 'local-commit')).toBe(false)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
  )

  test('autoblame and autofix delegate cleanly and guard remote actions', async () => {
    // Arrange
    const autoblame = await readExample('autoblame')
    const autofix = await readExample('autofix')
    expect(DEFAULT_FLOW_NAMES).toEqual([
      'autospec',
      'autoreview',
      'autoaddress',
      'autoblame',
      'autofix',
    ])
    expect(BUNDLED_DEFAULT_FLOWS.autoblame.trim()).toBe(autoblame.trim())
    expect(BUNDLED_DEFAULT_FLOWS.autofix.trim()).toBe(autofix.trim())

    // Act
    const blameLocal = selectSteps(autoblame, new Set(['--local']))
    const blameRemote = selectSteps(autoblame, new Set(['--remote-comment']))
    const fixLocal = selectSteps(autofix, new Set(['--local']))
    const fixPr = selectSteps(autofix, new Set(['--open-pr']))

    // Assert
    expect(blameLocal.map((s) => s.handler)).toEqual(['blame new --local'])
    expect(blameRemote.map((s) => s.handler)).toEqual([
      'blame new --local',
      'procedure: post blame summary to issue tracker',
    ])
    expect(fixLocal.map((s) => s.handler)).toEqual(['rootcause new', 'plan new', 'plan go'])
    expect(fixPr.map((s) => s.handler)).toEqual(['rootcause new', 'plan new', 'plan go', 'pr new'])
    expect(() => selectSteps(autoblame, new Set(['--local', '--remote-comment']))).toThrow(
      'contradictory',
    )
    expect(() => selectSteps(autofix, new Set(['--local', '--open-pr']))).toThrow('contradictory')
  })

  test('rejects unresolved handoffs, invalid names and unknown flags in fixtures', async () => {
    // Arrange
    const definition = await readExample('autospec')

    // Act / Assert
    expect(() =>
      selectSteps(definition.replace('draft-plan.plan_path', 'missing.plan_path'), new Set()),
    ).toThrow('Unresolved handoff')
    expect(() =>
      selectSteps(
        definition.replace('Receives: `{{input}}`', 'Receives: `{{unknown-input}}`'),
        new Set(),
      ),
    ).toThrow('Unresolved input')
    expect(() =>
      selectSteps(definition.replace('### 1. draft-plan', '### 1. ../escape'), new Set()),
    ).toThrow('Invalid step')
    expect(() =>
      selectSteps(definition.replace('Produces: `plan_path`', 'Produces: `plan/path`'), new Set()),
    ).toThrow('Invalid output')
    expect(() =>
      selectSteps(
        definition.replace('Unless: `--local`', 'Unless: `--unknown`'),
        new Set(['--remote-review']),
      ),
    ).toThrow('Unknown condition')
  })
})

// Helpers ---------------------------------------------------------------------
async function readExample(name: string): Promise<string> {
  return readFile(
    join(import.meta.dir, '..', '..', '..', '..', 'skills/difflab-flow/examples', `${name}.md`),
    'utf8',
  )
}

function selectSteps(definition: string, flags: Set<string>): Step[] {
  const declared = new Set(
    [...definition.matchAll(/^\| (--[a-z][a-z-]*)\s*\|/gm)].map((match) => match[1]),
  )
  for (const flag of flags) if (!declared.has(flag)) throw new Error(`Unknown flag: ${flag}`)
  if (
    flags.has('--local') &&
    (flags.has('--remote-review') || flags.has('--remote-comment') || flags.has('--open-pr'))
  )
    throw new Error('contradictory flags')
  const sections = [
    ...definition.matchAll(/^### (\d+)\. ([^\n]+)\n([\s\S]*?)(?=^### |^## |$(?![\s\S]))/gm),
  ]
  const steps = sections.map(([, , id, body]) => {
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid step')
    const value = (key: string) => {
      const match = body.match(new RegExp(`^- ${key}: (.+)$`, 'm'))
      if (!match) throw new Error(`Missing ${key}`)
      return match[1].replace(/^`|`$/g, '')
    }
    return {
      id,
      when: value('When'),
      unless: value('Unless'),
      handler: value('Handler'),
      requires: value('Requires'),
      receives: value('Receives'),
      produces: value('Produces'),
      instructions: value('Instructions'),
    }
  })
  for (const step of steps) {
    if (!/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/.test(step.produces)) throw new Error('Invalid output')
    for (const condition of [step.when, step.unless]) {
      if (condition !== 'always' && condition !== 'never' && !declared.has(condition))
        throw new Error('Unknown condition')
    }
  }
  const enabled = (condition: string) =>
    condition === 'always' || (condition !== 'never' && flags.has(condition))
  const selected = steps.filter((step) => enabled(step.when) && !enabled(step.unless))
  const inputs = new Set(
    [...definition.matchAll(/^\| ([a-z][a-z0-9-]*)\s*\| (?:yes|no)\s*\|/gm)].map(
      (match) => match[1],
    ),
  )
  for (const step of selected)
    for (const match of step.receives.matchAll(/\{\{(?!steps\.)([^{}]+)\}\}/g)) {
      if (!inputs.has(match[1])) throw new Error('Unresolved input')
    }
  for (const [index, step] of selected.entries()) {
    for (const match of step.receives.matchAll(/\{\{steps\.([\w-]+)\.([\w-]+)\}\}/g)) {
      if (
        !selected
          .slice(0, index)
          .some((producer) => producer.id === match[1] && producer.produces === match[2])
      )
        throw new Error('Unresolved handoff')
    }
  }
  return selected
}
