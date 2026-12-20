import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  RegressionArtifact,
  VerificationArtifact,
  type ParsedRegressionArtifact,
  type ParsedVerificationArtifact,
} from 'difflab-templates'
import { readTextOrNull } from 'utils/fsx'
import { createTempDirectory } from 'utils/testx'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(import.meta.dir, '..', '..')
const SKILLS_EVAL_ROOT = resolve(import.meta.dir)
const FIXTURES_DIR = join(SKILLS_EVAL_ROOT, 'fixtures')
const RECORDINGS_DIR = join(SKILLS_EVAL_ROOT, 'recordings')
const OUTPUTS_DIR = join(REPO_ROOT, 'e2e', 'outputs', 'skills')
const VERIFY_SKILL_DIR = join(REPO_ROOT, 'skills', 'difflab-verify')
const CLI_DIST_ENTRY = join(REPO_ROOT, 'apps', 'difflab-cli', 'dist', 'index.js')
const PLAN_SLUG = '261220-demo'

// Types -----------------------------------------------------------------------
/** Supported execution modes for the Promptfoo skill evaluation provider. */
export type SkillEvalMode = 'replay' | 'live' | 'record'

/** Supported coding agent CLIs for live and record runs. */
export type SkillEvalAgent = 'claude' | 'codex' | 'agy' | 'opencode'

/** Promptfoo `exec:` context payload passed as `argv[4]`. */
type PromptfooExecContext = {
  vars?: {
    caseId?: string
    fixture?: string
  }
}

/** Deterministic recording persisted under `e2e/skills/recordings/` for zero-cost CI replay. */
export type SkillEvalRecording = {
  schemaVersion: 1
  recordingSource: 'baseline' | 'live'
  caseId: string
  agent: string
  recordedAt: string
  skillSha256: string
  prompt: string
  reply: string
  gitDiff: string
  evidencePath: string | null
  evidenceMarkdown: string | null
  regressionPath?: string | null
  regressionMarkdown?: string | null
  logsTxt: string | null
  parsedReport: ParsedVerificationArtifact | null
  parsedRegression?: ParsedRegressionArtifact | null
}

// API -------------------------------------------------------------------------
/** Run one Promptfoo `exec:` evaluation turn in `replay`, `live`, or `record` mode. */
export async function runSkillEvalTurn(
  prompt: string,
  context: PromptfooExecContext,
): Promise<SkillEvalRecording> {
  const caseId = context.vars?.caseId?.trim()
  const fixture = context.vars?.fixture?.trim()
  if (!caseId || !fixture) {
    throw new Error('Promptfoo test case must declare vars.caseId and vars.fixture')
  }

  const mode = parseMode(process.env.DIFFLAB_SKILL_EVAL_MODE)
  const agent = parseAgent(process.env.DIFFLAB_SKILL_EVAL_AGENT)
  const currentSkillSha = await computeDirectorySha256(VERIFY_SKILL_DIR)

  if (mode === 'replay') {
    return await runReplay(caseId, currentSkillSha)
  }

  return await runLiveOrRecord({
    mode,
    agent,
    caseId,
    fixture,
    prompt,
    skillSha256: currentSkillSha,
  })
}

// Helpers ---------------------------------------------------------------------
async function runReplay(caseId: string, currentSkillSha: string): Promise<SkillEvalRecording> {
  const recordingPath = await resolveRecordingPath(caseId)
  const raw = await readFile(recordingPath, 'utf8')
  const stored = JSON.parse(raw) as SkillEvalRecording
  const parsedReport = stored.evidenceMarkdown
    ? VerificationArtifact.parse({ slug: 'phase-1-evidence', reportMd: stored.evidenceMarkdown })
        .data
    : null
  const parsedRegression = stored.regressionMarkdown
    ? RegressionArtifact.parse({ slug: 'phase-1-regression', reportMd: stored.regressionMarkdown })
        .data
    : null
  const hydrated: SkillEvalRecording = {
    ...stored,
    parsedReport,
    parsedRegression,
  }

  await retainOutputs(caseId, hydrated, {
    mode: 'replay',
    recordingPath,
    currentSkillSha,
    recordingStale: stored.skillSha256 !== currentSkillSha,
  })
  return hydrated
}

async function runLiveOrRecord(input: {
  mode: 'live' | 'record'
  agent: SkillEvalAgent
  caseId: string
  fixture: string
  prompt: string
  skillSha256: string
}): Promise<SkillEvalRecording> {
  const temp = await createTempDirectory(`difflab-skill-eval-${input.caseId}-`)
  try {
    const difflabHome = join(temp.path, 'difflab-home')
    const checkout = join(temp.path, 'repo')
    await mkdir(difflabHome, { recursive: true })
    await cp(join(FIXTURES_DIR, input.fixture), checkout, { recursive: true })

    // Install skills/difflab-verify into the fixture checkout for the agent CLI.
    for (const skillTarget of [
      join(checkout, '.agents', 'skills', 'difflab-verify'),
      join(checkout, '.claude', 'skills', 'difflab-verify'),
    ]) {
      await mkdir(dirname(skillTarget), { recursive: true })
      await cp(VERIFY_SKILL_DIR, skillTarget, { recursive: true })
    }

    await initFixtureRepo(checkout, difflabHome)

    // Move fixture PLAN.md into the initialized .difflab/plans/<slug>/ directory.
    const planDir = join(checkout, '.difflab', 'plans', PLAN_SLUG)
    await mkdir(planDir, { recursive: true })
    const fixturePlan = join(checkout, 'PLAN.md')
    await cp(fixturePlan, join(planDir, 'PLAN.md'))
    await rm(fixturePlan)
    await execFileAsync('git', ['add', '-A'], { cwd: checkout })
    await execFileAsync('git', ['commit', '-m', 'chore: fixture baseline'], { cwd: checkout })

    const reply = await invokeAgentCli(input.agent, input.prompt, checkout, difflabHome)
    const { stdout: gitDiff } = await execFileAsync('git', ['diff', 'HEAD'], { cwd: checkout })

    const evidenceRel = `.difflab/plans/${PLAN_SLUG}/evidence/phase-1-evidence.md`
    const evidenceFull = join(checkout, evidenceRel)
    const evidenceMarkdown = await readTextOrNull(evidenceFull)
    const regressionCandidates = [
      `.difflab/plans/${PLAN_SLUG}/evidence/regression-testing.md`,
      `.difflab/plans/${PLAN_SLUG}/evidence/phase-1-regression.md`,
    ]
    let regressionRel: string | null = null
    let regressionMarkdown: string | null = null
    for (const candidate of regressionCandidates) {
      const text = await readTextOrNull(join(checkout, candidate))
      if (text !== null) {
        regressionRel = candidate
        regressionMarkdown = text
        break
      }
    }
    const logsTxt = await readTextOrNull(join(planDir, 'logs.txt'))
    const parsedReport = evidenceMarkdown
      ? VerificationArtifact.parse({ slug: 'phase-1-evidence', reportMd: evidenceMarkdown }).data
      : null
    const parsedRegression = regressionMarkdown
      ? RegressionArtifact.parse({
          slug: regressionRel?.endsWith('regression-testing.md')
            ? 'regression-testing'
            : 'phase-1-regression',
          reportMd: regressionMarkdown,
        }).data
      : null

    const recording: SkillEvalRecording = {
      schemaVersion: 1,
      recordingSource: 'live',
      caseId: input.caseId,
      agent: input.agent,
      recordedAt: new Date().toISOString(),
      skillSha256: input.skillSha256,
      prompt: input.prompt,
      reply,
      gitDiff,
      evidencePath: evidenceMarkdown ? evidenceRel : null,
      evidenceMarkdown,
      regressionPath: regressionRel,
      regressionMarkdown,
      logsTxt,
      parsedReport,
      parsedRegression,
    }

    if (input.mode === 'record') {
      await mkdir(RECORDINGS_DIR, { recursive: true })
      await writeFile(
        join(RECORDINGS_DIR, `${input.caseId}.${input.agent}.json`),
        `${JSON.stringify(recording, null, 2)}\n`,
        'utf8',
      )
    }

    await retainOutputs(input.caseId, recording, {
      mode: input.mode,
      recordingPath: null,
      currentSkillSha: input.skillSha256,
      recordingStale: false,
    })

    return recording
  } finally {
    await temp.cleanup()
  }
}

async function initFixtureRepo(checkout: string, difflabHome: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'feature/eval'], { cwd: checkout })
  await execFileAsync('git', ['config', 'user.email', 'eval@difflab.local'], { cwd: checkout })
  await execFileAsync('git', ['config', 'user.name', 'Difflab Eval'], { cwd: checkout })
  await execFileAsync(
    'git',
    ['remote', 'add', 'origin', 'https://github.com/difflab-io/eval-fixture.git'],
    { cwd: checkout },
  )
  const env = { ...process.env, DIFFLAB_HOME: difflabHome }
  await execFileAsync(
    'bun',
    [
      CLI_DIST_ENTRY,
      'project',
      'add',
      'EVAL',
      '--name',
      'Eval Fixture',
      '--repo',
      'https://github.com/difflab-io/eval-fixture.git',
    ],
    { cwd: checkout, env },
  )
  await execFileAsync('bun', [CLI_DIST_ENTRY, 'init', 'EVAL'], { cwd: checkout, env })
}

async function invokeAgentCli(
  agent: SkillEvalAgent,
  prompt: string,
  cwd: string,
  difflabHome: string,
): Promise<string> {
  const env = { ...process.env, DIFFLAB_HOME: difflabHome }
  const commandMap: Record<SkillEvalAgent, [string, string[]]> = {
    claude: ['claude', ['--dangerously-skip-permissions', '--print', prompt]],
    codex: [
      'codex',
      ['exec', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', prompt],
    ],
    agy: ['agy', ['--dangerously-skip-permissions', '--print', prompt]],
    opencode: ['opencode', ['run', prompt]],
  }
  const [bin, args] = commandMap[agent]
  const { stdout } = await execFileAsync(bin, args, { cwd, env, timeout: 180_000 })
  return stdout.trim()
}

async function resolveRecordingPath(caseId: string): Promise<string> {
  const preferredAgent = process.env.DIFFLAB_SKILL_EVAL_AGENT?.trim()
  const entries = await readdir(RECORDINGS_DIR)
  if (preferredAgent) {
    const exact = `${caseId}.${preferredAgent}.json`
    if (entries.includes(exact)) return join(RECORDINGS_DIR, exact)
  }
  const liveMatch = entries.find(
    (file) =>
      file.startsWith(`${caseId}.`) && file.endsWith('.json') && !file.includes('.baseline.'),
  )
  if (liveMatch) return join(RECORDINGS_DIR, liveMatch)
  const baseline = `${caseId}.baseline.json`
  if (entries.includes(baseline)) return join(RECORDINGS_DIR, baseline)
  throw new Error(`Missing recording for case "${caseId}" in ${RECORDINGS_DIR}`)
}

async function retainOutputs(
  caseId: string,
  recording: SkillEvalRecording,
  meta: {
    mode: SkillEvalMode
    recordingPath: string | null
    currentSkillSha: string
    recordingStale: boolean
  },
): Promise<void> {
  const caseDir = join(OUTPUTS_DIR, caseId)
  await rm(caseDir, { recursive: true, force: true })
  await mkdir(caseDir, { recursive: true })
  await writeFile(
    join(caseDir, 'result.json'),
    `${JSON.stringify({ meta, recording }, null, 2)}\n`,
    'utf8',
  )
  if (recording.evidenceMarkdown) {
    await writeFile(join(caseDir, 'phase-1-evidence.md'), recording.evidenceMarkdown, 'utf8')
  }
  if (recording.regressionMarkdown) {
    await writeFile(join(caseDir, 'phase-1-regression.md'), recording.regressionMarkdown, 'utf8')
  }
}

async function computeDirectorySha256(dir: string): Promise<string> {
  const hash = createHash('sha256')
  const files = await walkSortedFiles(dir)
  for (const file of files) {
    hash.update(file.slice(dir.length))
    hash.update('\0')
    hash.update(await readFile(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

async function walkSortedFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const results: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await walkSortedFiles(full)))
    } else if (entry.isFile()) {
      results.push(full)
    }
  }
  return results
}

function parseMode(raw: string | undefined): SkillEvalMode {
  const normalized = raw?.trim().toLowerCase()
  if (normalized === 'live' || normalized === 'record') return normalized
  return 'replay'
}

function parseAgent(raw: string | undefined): SkillEvalAgent {
  const normalized = raw?.trim().toLowerCase()
  if (
    normalized === 'claude' ||
    normalized === 'codex' ||
    normalized === 'agy' ||
    normalized === 'opencode'
  ) {
    return normalized
  }
  return 'claude'
}

if (import.meta.main) {
  const prompt = process.argv[2] ?? ''
  const contextArg = process.argv[4] ?? '{}'
  const context = JSON.parse(contextArg) as PromptfooExecContext
  const result = await runSkillEvalTurn(prompt, context)
  process.stdout.write(`${JSON.stringify(result)}\n`)
}
