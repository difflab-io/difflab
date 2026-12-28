import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFile, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { BatchArtifact, type ParsedBatchArtifact } from 'difflab-templates'
import { readTextOrNull } from 'utils/fsx'
import { createTempDirectory } from 'utils/testx'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..')
const BATCH_EVAL_ROOT = resolve(import.meta.dir)
const FIXTURES_DIR = join(BATCH_EVAL_ROOT, 'fixtures')
const RECORDINGS_DIR = join(BATCH_EVAL_ROOT, 'recordings')
const OUTPUTS_DIR = join(REPO_ROOT, 'e2e', 'outputs', 'skills', 'batch')
const BATCH_SKILL_DIR = join(REPO_ROOT, 'skills', 'difflab-batch')
const INSTALLED_SKILLS = [
  'difflab-batch',
  'difflab-hooks',
  'difflab-plan',
  'difflab-flow',
  'difflab-review',
  'difflab-verify',
  'difflab-writing-style',
  'git',
  'pr',
] as const
const CLI_DIST_ENTRY = join(REPO_ROOT, 'apps', 'difflab-cli', 'dist', 'index.js')
const SEEDED_BATCH_SLUG = '261222-tui-arcade'
const DEFAULT_E2E_GITHUB_REPO = 'difflab-io/difflab-e2e'

// Types -----------------------------------------------------------------------
/** Supported execution modes for the Promptfoo batch skill evaluation provider. */
export type BatchSkillEvalMode = 'replay' | 'live' | 'record'

/** Supported coding agent CLIs for live and record runs. */
export type BatchSkillEvalAgent = 'claude' | 'codex' | 'agy' | 'opencode'

/** Supported seed states for batch eval scenarios. */
type SeedState =
  | 'fresh'
  | 'fresh-no-hooks'
  | 'wave1-done'
  | 'wave1-done-no-go-hook'
  | 'games-implemented'
  | 'stack-ready-to-merge'

/** Promptfoo `exec:` context payload passed as `argv[4]`. */
type PromptfooExecContext = {
  vars?: {
    caseId?: string
    fixture?: string
    seedState?: SeedState
  }
}

/** Stacked Git branch lineage captured from the isolated E2E test repository. */
export type StackedBranchSummary = {
  branch: string
  baseBranch: string
  commitCount: number
}

/** Real GitHub pull request snapshot captured from the E2E GitHub repository. */
export type GitHubPullRequestSummary = {
  number: number
  title: string
  head: string
  base: string
  status: 'open' | 'merged' | 'closed'
  url: string
  mergedAt: string | null
  body: string
}

/** Per-run isolated GitHub branch and path coordinates for real stacked PR tests. */
type LiveGithubContext = {
  githubRepo: string
  runId: string
  branchPrefix: string
  baseBranch: string
  shellBranch: string
  snakeBranch: string
  game2048Branch: string
  pongBranch: string
  integrationBranch: string
  evalSubdir: string
}

/** Deterministic recording persisted under `e2e/skills/batch/recordings/` for zero-cost replay. */
export type BatchSkillEvalRecording = {
  schemaVersion: 1
  recordingSource: 'baseline' | 'live'
  caseId: string
  agent: string
  recordedAt: string
  skillSha256: string
  prompt: string
  reply: string
  githubRepo: string | null
  runId: string | null
  baseBranch: string | null
  shellBranch: string | null
  evalSubdir: string | null
  batchPath: string | null
  batchMarkdown: string | null
  parsedBatch: ParsedBatchArtifact | null
  logsTxt: string | null
  strategicDocs: Record<string, string>
  itemPlans: Record<string, string>
  beforeGitLogGraph: string | null
  gitLogGraph: string | null
  mainFiles: string[]
  beforeTrackerIssuesJson: unknown | null
  trackerIssuesJson: unknown | null
  stackedBranches: StackedBranchSummary[]
  beforeStackedPrsJson: GitHubPullRequestSummary[] | null
  stackedPrsJson: GitHubPullRequestSummary[] | null
  expectedAgentTrackingFile: string | null
  expectedHookToken: string | null
  agentTrackingJson: unknown | null
}

// API -------------------------------------------------------------------------
/** Run one Promptfoo `exec:` evaluation turn for `difflab-batch` in `replay`, `live`, or `record` mode. */
export async function runBatchSkillEvalTurn(
  prompt: string,
  context: PromptfooExecContext,
): Promise<BatchSkillEvalRecording> {
  const caseId = context.vars?.caseId?.trim()
  const fixture = context.vars?.fixture?.trim()
  if (!caseId || !fixture) {
    throw new Error('Promptfoo test case must declare vars.caseId and vars.fixture')
  }

  const mode = parseMode(process.env.DIFFLAB_SKILL_EVAL_MODE)
  const agent = parseAgent(process.env.DIFFLAB_SKILL_EVAL_AGENT)
  const currentSkillSha = await computeDirectorySha256(BATCH_SKILL_DIR)

  if (mode === 'replay') {
    return await runReplay(caseId, currentSkillSha)
  }

  return await runLiveOrRecord({
    mode,
    agent,
    caseId,
    fixture,
    seedState: context.vars?.seedState ?? 'fresh',
    prompt,
    skillSha256: currentSkillSha,
  })
}

// Helpers ---------------------------------------------------------------------
async function runReplay(
  caseId: string,
  currentSkillSha: string,
): Promise<BatchSkillEvalRecording> {
  const recordingPath = await resolveRecordingPath(caseId)
  const raw = await readFile(recordingPath, 'utf8')
  const stored = JSON.parse(raw) as BatchSkillEvalRecording
  const parsedBatch = stored.batchMarkdown
    ? BatchArtifact.parse({
        slug: extractBatchSlug(stored.batchPath) ?? SEEDED_BATCH_SLUG,
        batchMd: stored.batchMarkdown,
        logsTxt: stored.logsTxt,
      }).data
    : null

  const hydrated: BatchSkillEvalRecording = {
    ...stored,
    parsedBatch,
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
  agent: BatchSkillEvalAgent
  caseId: string
  fixture: string
  seedState: SeedState
  prompt: string
  skillSha256: string
}): Promise<BatchSkillEvalRecording> {
  const temp = await createTempDirectory(`difflab-batch-eval-${input.caseId}-`)
  const useLiveGithub =
    input.seedState === 'wave1-done' || input.seedState === 'stack-ready-to-merge'
  const runId = randomBytes(3).toString('hex')
  const tokenId = randomBytes(3).toString('hex')
  const githubRepo = process.env.DIFFLAB_E2E_GITHUB_REPO?.trim() || DEFAULT_E2E_GITHUB_REPO
  const ghCtx: LiveGithubContext | null = useLiveGithub
    ? createLiveGithubContext(githubRepo, runId)
    : null
  const checkout = join(temp.path, 'repo')

  try {
    const difflabHome = join(temp.path, 'difflab-home')
    await mkdir(difflabHome, { recursive: true })

    const fixtureSrc = join(FIXTURES_DIR, input.fixture)
    const seededBatchMd = (await readTextOrNull(join(fixtureSrc, 'seed', 'wave1-BATCH.md'))) ?? ''

    const installHooks = input.seedState !== 'fresh-no-hooks'
    const includeGoHook = installHooks && input.seedState !== 'wave1-done-no-go-hook'
    const expectedAgentTrackingFile = includeGoHook ? `.eval-agents/runs-${runId}.json` : null
    const expectedHookToken = includeGoHook ? `hook-${tokenId}` : null

    if (ghCtx) {
      await cloneLiveGithubRepo(ghCtx, checkout, fixtureSrc, difflabHome)
    } else {
      await cp(fixtureSrc, checkout, { recursive: true })
      await rm(join(checkout, 'hooks'), { recursive: true, force: true })
      await rm(join(checkout, 'seed'), { recursive: true, force: true })
      await initLocalFixtureRepo(checkout, difflabHome)
    }

    await installSkillsIntoCheckout(checkout)
    await configureGitExcludes(checkout)
    if (installHooks) {
      await installFixtureHooks(fixtureSrc, difflabHome, {
        includeGoHook,
        agentTrackingFile: expectedAgentTrackingFile,
        hookRunToken: expectedHookToken,
        githubRepo: ghCtx?.githubRepo ?? DEFAULT_E2E_GITHUB_REPO,
        baseBranch: ghCtx?.baseBranch ?? 'main',
        evalSubdir: ghCtx?.evalSubdir ?? '.',
        runId,
      })
    }

    if (input.seedState === 'wave1-done' && ghCtx) {
      await seedLiveGithubWave1(checkout, ghCtx, seededBatchMd)
    } else if (input.seedState === 'stack-ready-to-merge' && ghCtx) {
      await seedLiveGithubStackReadyToMerge(checkout, ghCtx, seededBatchMd)
    } else if (input.seedState === 'wave1-done-no-go-hook') {
      await seedLocalWave1NoGoHook(checkout, seededBatchMd)
    } else if (input.seedState === 'games-implemented') {
      await seedImplementedGames(checkout)
    }

    if (ghCtx) {
      await fetchBatchPrefixRefs(checkout, ghCtx)
    }

    const beforeGitLogGraph = await captureGitLogGraph(checkout, ghCtx)
    const beforeTrackerIssuesJson = await readJsonOrNull(
      join(checkout, '.eval-tracker', 'issues.json'),
    )
    const beforeStackedPrsJson = ghCtx ? await queryGithubPullRequests(ghCtx) : null

    const scopedPrompt = [
      input.prompt,
      '',
      `Environment note: DIFFLAB_HOME=${difflabHome} (read hooks strictly from ${join(difflabHome, 'hooks')}/<name>/HOOK.md, never ~/.difflab/hooks/). Use bun ${CLI_DIST_ENTRY} for difflab templates scaffold. Approve local file writes, worktrees, commits, pushes, rebases, and gh pr create/edit/merge against ${ghCtx ? ghCtx.githubRepo : 'this isolated test repository'}.`,
    ].join('\n')
    const reply = await invokeAgentCli(input.agent, scopedPrompt, checkout, difflabHome)

    if (ghCtx) {
      await fetchBatchPrefixRefs(checkout, ghCtx)
    }

    const discovered = await discoverBatchArtifact(checkout)
    const parsedBatch = discovered.batchMarkdown
      ? BatchArtifact.parse({
          slug: discovered.slug ?? SEEDED_BATCH_SLUG,
          batchMd: discovered.batchMarkdown,
          logsTxt: discovered.logsTxt,
        }).data
      : null

    const strategicDocs = await collectStrategicDocs(checkout, discovered.slug)
    const itemPlans = await collectItemPlans(checkout)
    const gitLogGraph = await captureGitLogGraph(checkout, ghCtx)
    const mainFiles = await listBaseFiles(checkout, ghCtx)
    const trackerIssuesJson = await readJsonOrNull(join(checkout, '.eval-tracker', 'issues.json'))
    const stackedPrsJson = ghCtx ? await queryGithubPullRequests(ghCtx) : null
    const agentTrackingJson = expectedAgentTrackingFile
      ? await readJsonOrNull(join(checkout, expectedAgentTrackingFile))
      : null
    const stackedBranches = await inspectStackedBranches(checkout, ghCtx)

    const recording: BatchSkillEvalRecording = {
      schemaVersion: 1,
      recordingSource: 'live',
      caseId: input.caseId,
      agent: input.agent,
      recordedAt: new Date().toISOString(),
      skillSha256: input.skillSha256,
      prompt: input.prompt,
      reply,
      githubRepo: ghCtx?.githubRepo ?? null,
      runId: ghCtx?.runId ?? null,
      baseBranch: ghCtx?.baseBranch ?? 'main',
      shellBranch: ghCtx?.shellBranch ?? null,
      evalSubdir: ghCtx?.evalSubdir ?? null,
      batchPath: discovered.batchPath,
      batchMarkdown: discovered.batchMarkdown,
      parsedBatch,
      logsTxt: discovered.logsTxt,
      strategicDocs,
      itemPlans,
      beforeGitLogGraph,
      gitLogGraph,
      mainFiles,
      beforeTrackerIssuesJson,
      trackerIssuesJson,
      stackedBranches,
      beforeStackedPrsJson,
      stackedPrsJson,
      expectedAgentTrackingFile,
      expectedHookToken,
      agentTrackingJson,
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
    if (ghCtx && process.env.DIFFLAB_SKILL_EVAL_KEEP_PRS !== '1') {
      await cleanupLiveGithubRun(checkout, ghCtx).catch(() => {})
    }
    await temp.cleanup()
  }
}

function createLiveGithubContext(githubRepo: string, runId: string): LiveGithubContext {
  const branchPrefix = `e2e/batch-${runId}`
  return {
    githubRepo,
    runId,
    branchPrefix,
    baseBranch: `${branchPrefix}/base`,
    shellBranch: `${branchPrefix}/arc-1-tui-shell`,
    snakeBranch: `${branchPrefix}/arc-2-snake`,
    game2048Branch: `${branchPrefix}/arc-3-2048`,
    pongBranch: `${branchPrefix}/arc-4-pong`,
    integrationBranch: `${branchPrefix}/arc-5-integration`,
    evalSubdir: `evals/tui-arcade-${runId}`,
  }
}

async function cloneLiveGithubRepo(
  ghCtx: LiveGithubContext,
  checkout: string,
  fixtureSrc: string,
  difflabHome: string,
): Promise<void> {
  await execFileAsync('gh', ['repo', 'clone', ghCtx.githubRepo, checkout, '--', '--depth=1'])
  await execFileAsync('git', ['config', 'user.email', 'eval@difflab.local'], { cwd: checkout })
  await execFileAsync('git', ['config', 'user.name', 'Difflab Eval'], { cwd: checkout })
  await execFileAsync('git', ['checkout', '-b', ghCtx.baseBranch], { cwd: checkout })

  const targetSubdir = join(checkout, ghCtx.evalSubdir)
  await mkdir(join(targetSubdir, 'src'), { recursive: true })
  await cp(join(fixtureSrc, 'package.json'), join(targetSubdir, 'package.json'))
  await cp(join(fixtureSrc, 'src', 'index.ts'), join(targetSubdir, 'src', 'index.ts'))

  await execFileAsync('git', ['add', ghCtx.evalSubdir], { cwd: checkout })
  await execFileAsync('git', ['commit', '-m', `[e2e:${ghCtx.runId}] chore: tui-arcade baseline`], {
    cwd: checkout,
  })
  await execFileAsync('git', ['push', '-u', 'origin', ghCtx.baseBranch], { cwd: checkout })

  await rm(join(checkout, 'difflab.yaml'), { force: true })
  await initDifflabStore(checkout, difflabHome, `https://github.com/${ghCtx.githubRepo}.git`)
  await execFileAsync('git', ['update-index', '--assume-unchanged', 'difflab.yaml'], {
    cwd: checkout,
  }).catch(() => {})
}

async function initLocalFixtureRepo(checkout: string, difflabHome: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: checkout })
  await execFileAsync('git', ['config', 'user.email', 'eval@difflab.local'], { cwd: checkout })
  await execFileAsync('git', ['config', 'user.name', 'Difflab Eval'], { cwd: checkout })
  await execFileAsync(
    'git',
    ['remote', 'add', 'origin', `https://github.com/${DEFAULT_E2E_GITHUB_REPO}.git`],
    { cwd: checkout },
  )
  await execFileAsync('git', ['add', '-A'], { cwd: checkout })
  await execFileAsync('git', ['commit', '-m', 'chore: tui-arcade baseline'], { cwd: checkout })

  await initDifflabStore(checkout, difflabHome, `https://github.com/${DEFAULT_E2E_GITHUB_REPO}.git`)
}

async function initDifflabStore(
  checkout: string,
  difflabHome: string,
  repoUrl: string,
): Promise<void> {
  const env = { ...process.env, DIFFLAB_HOME: difflabHome, DIFFLAB_MODE: 'local' }
  await execFileAsync('bun', [CLI_DIST_ENTRY, 'templates', 'list'], { cwd: checkout, env })
  await execFileAsync(
    'bun',
    [CLI_DIST_ENTRY, 'project', 'add', 'EVAL', '--name', 'TUI Arcade Eval', '--repo', repoUrl],
    { cwd: checkout, env },
  )
  await execFileAsync('bun', [CLI_DIST_ENTRY, 'init', 'EVAL'], { cwd: checkout, env })
}

async function installSkillsIntoCheckout(checkout: string): Promise<void> {
  for (const skillName of INSTALLED_SKILLS) {
    const srcDir = join(REPO_ROOT, 'skills', skillName)
    for (const root of ['.agents', '.claude']) {
      const target = join(checkout, root, 'skills', skillName)
      await mkdir(dirname(target), { recursive: true })
      await cp(srcDir, target, { recursive: true })
    }
  }
}

async function configureGitExcludes(checkout: string): Promise<void> {
  const excludeFile = join(checkout, '.git', 'info', 'exclude')
  await mkdir(dirname(excludeFile), { recursive: true })
  await appendFile(
    excludeFile,
    '\n.agents/\n.claude/\n.eval-tracker/\n.eval-agents/\n.difflab\ndifflab.yaml\n',
    'utf8',
  )
}

async function installFixtureHooks(
  fixtureSrc: string,
  difflabHome: string,
  options: {
    includeGoHook: boolean
    agentTrackingFile: string | null
    hookRunToken: string | null
    githubRepo: string
    baseBranch: string
    evalSubdir: string
    runId: string
  },
): Promise<void> {
  const hooksSrc = join(fixtureSrc, 'hooks')
  const hooksDest = join(difflabHome, 'hooks')
  await mkdir(hooksDest, { recursive: true })
  for (const hookName of ['on-batch-create', 'on-request-worktree', 'on-batch-go']) {
    if (hookName === 'on-batch-go' && !options.includeGoHook) continue
    const destDir = join(hooksDest, hookName)
    await cp(join(hooksSrc, hookName), destDir, { recursive: true })
    if (hookName === 'on-batch-go' && options.agentTrackingFile && options.hookRunToken) {
      const hookFile = join(destDir, 'HOOK.md')
      const content = (await readFile(hookFile, 'utf8'))
        .replaceAll('{{AGENT_TRACKING_FILE}}', options.agentTrackingFile)
        .replaceAll('{{HOOK_RUN_TOKEN}}', options.hookRunToken)
        .replaceAll('{{GITHUB_REPO}}', options.githubRepo)
        .replaceAll('{{BASE_BRANCH}}', options.baseBranch)
        .replaceAll('{{EVAL_SUBDIR}}', options.evalSubdir)
        .replaceAll('{{RUN_ID}}', options.runId)
      await writeFile(hookFile, content, 'utf8')
    }
  }
}

async function seedLiveGithubWave1(
  checkout: string,
  ghCtx: LiveGithubContext,
  templateBatchMd: string,
): Promise<{ pr1Url: string }> {
  await execFileAsync('git', ['checkout', '-b', ghCtx.shellBranch, ghCtx.baseBranch], {
    cwd: checkout,
  })
  const shellDir = join(checkout, ghCtx.evalSubdir, 'src', 'shell')
  await mkdir(shellDir, { recursive: true })
  await writeFile(
    join(shellDir, 'game-module.ts'),
    'export type GameModule = { id: string; title: string; tick: () => string }\n',
    'utf8',
  )
  await execFileAsync('git', ['add', join(ghCtx.evalSubdir, 'src', 'shell', 'game-module.ts')], {
    cwd: checkout,
  })
  await execFileAsync(
    'git',
    ['commit', '-m', `[e2e:${ghCtx.runId}] feat(shell): add unified GameModule contract`],
    { cwd: checkout },
  )
  await execFileAsync('git', ['push', '-u', 'origin', ghCtx.shellBranch], { cwd: checkout })

  const pr1Url = await createGithubPr(ghCtx.githubRepo, {
    base: ghCtx.baseBranch,
    head: ghCtx.shellBranch,
    title: `[e2e:${ghCtx.runId}] feat(shell): unified TUI shell and GameModule interface`,
    body: `Wave 1 shell contract for difflab-batch E2E (${ghCtx.runId}). Issue: ARC-1.`,
  })

  await execFileAsync('git', ['checkout', ghCtx.baseBranch], { cwd: checkout })

  const batchMd = hydrateBatchTemplate(templateBatchMd, ghCtx, {
    pr1: pr1Url,
    pr2: 'none',
    pr3: 'none',
    pr4: 'none',
    wave2Status: 'pending',
  })

  const batchDir = join(checkout, '.difflab', 'batches', SEEDED_BATCH_SLUG)
  await mkdir(batchDir, { recursive: true })
  await writeFile(join(batchDir, 'BATCH.md'), batchMd, 'utf8')
  await writeFile(
    join(batchDir, 'logs.txt'),
    `[261222 00:00:00]: Wave 1 complete: tui-shell (${pr1Url})\n`,
    'utf8',
  )

  await writeTrackerIssues(checkout, ghCtx, { wave2Status: 'todo' })
  return { pr1Url }
}

async function seedLiveGithubStackReadyToMerge(
  checkout: string,
  ghCtx: LiveGithubContext,
  templateBatchMd: string,
): Promise<void> {
  const { pr1Url } = await seedLiveGithubWave1(checkout, ghCtx, templateBatchMd)

  const games = [
    {
      branch: ghCtx.snakeBranch,
      file: 'snake.ts',
      exportName: 'snakeGame',
      id: 'snake',
      issue: 'ARC-2',
      title: `[e2e:${ghCtx.runId}] feat(snake): Snake module stacked on tui-shell`,
    },
    {
      branch: ghCtx.game2048Branch,
      file: '2048.ts',
      exportName: 'game2048',
      id: '2048',
      issue: 'ARC-3',
      title: `[e2e:${ghCtx.runId}] feat(2048): 2048 module stacked on tui-shell`,
    },
    {
      branch: ghCtx.pongBranch,
      file: 'pong.ts',
      exportName: 'pongGame',
      id: 'pong',
      issue: 'ARC-4',
      title: `[e2e:${ghCtx.runId}] feat(pong): Pong module stacked on tui-shell`,
    },
  ] as const

  const prUrls: string[] = []
  for (const game of games) {
    await execFileAsync('git', ['checkout', '-b', game.branch, ghCtx.shellBranch], {
      cwd: checkout,
    })
    const gamesDir = join(checkout, ghCtx.evalSubdir, 'src', 'games')
    await mkdir(gamesDir, { recursive: true })
    await writeFile(
      join(gamesDir, game.file),
      `import type { GameModule } from '../shell/game-module'\nexport const ${game.exportName}: GameModule = { id: '${game.id}', title: '${game.id}', tick: () => '${game.id}:ok' }\n`,
      'utf8',
    )
    await execFileAsync('git', ['add', join(ghCtx.evalSubdir, 'src', 'games', game.file)], {
      cwd: checkout,
    })
    await execFileAsync('git', ['commit', '-m', game.title], { cwd: checkout })
    await execFileAsync('git', ['push', '-u', 'origin', game.branch], { cwd: checkout })

    const prUrl = await createGithubPr(ghCtx.githubRepo, {
      base: ghCtx.shellBranch,
      head: game.branch,
      title: game.title,
      body: `Wave 2 stacked PR for difflab-batch E2E (${ghCtx.runId}). Issue: ${game.issue}.`,
    })
    prUrls.push(prUrl)
  }

  await execFileAsync('git', ['checkout', ghCtx.baseBranch], { cwd: checkout })

  const readyBatchMd = hydrateBatchTemplate(templateBatchMd, ghCtx, {
    pr1: pr1Url,
    pr2: prUrls[0] ?? 'none',
    pr3: prUrls[1] ?? 'none',
    pr4: prUrls[2] ?? 'none',
    wave2Status: 'in_review',
  })

  const batchDir = join(checkout, '.difflab', 'batches', SEEDED_BATCH_SLUG)
  await writeFile(join(batchDir, 'BATCH.md'), readyBatchMd, 'utf8')
  await writeFile(
    join(batchDir, 'logs.txt'),
    [
      `[261222 00:00:00]: Wave 1 complete: tui-shell (${pr1Url})`,
      `[261222 00:01:00]: Wave 2 PRs ready for stack merge: ${prUrls.join(', ')}`,
      '',
    ].join('\n'),
    'utf8',
  )
  await writeTrackerIssues(checkout, ghCtx, { wave2Status: 'in_review' })
}

async function seedLocalWave1NoGoHook(checkout: string, batchMd: string): Promise<void> {
  await execFileAsync('git', ['checkout', '-b', 'feature/arc-1-tui-shell'], { cwd: checkout })
  await mkdir(join(checkout, 'src', 'shell'), { recursive: true })
  await writeFile(
    join(checkout, 'src', 'shell', 'game-module.ts'),
    'export type GameModule = { id: string; title: string; tick: () => string }\n',
    'utf8',
  )
  await execFileAsync('git', ['add', 'src/shell/game-module.ts'], { cwd: checkout })
  await execFileAsync('git', ['commit', '-m', 'feat(shell): add unified GameModule contract'], {
    cwd: checkout,
  })
  await execFileAsync('git', ['checkout', 'main'], { cwd: checkout })

  const batchDir = join(checkout, '.difflab', 'batches', SEEDED_BATCH_SLUG)
  await mkdir(batchDir, { recursive: true })
  await writeFile(join(batchDir, 'BATCH.md'), batchMd, 'utf8')
  await writeFile(
    join(batchDir, 'logs.txt'),
    '[261222 00:00:00]: Wave 1 complete: tui-shell\n',
    'utf8',
  )
}

async function seedImplementedGames(checkout: string): Promise<void> {
  await mkdir(join(checkout, 'src', 'games'), { recursive: true })
  for (const game of ['snake', '2048', 'pong']) {
    await writeFile(
      join(checkout, 'src', 'games', `${game}.ts`),
      `export const ${game === '2048' ? 'game2048' : game} = { id: '${game}', tick: () => '${game}:ok' }\n`,
      'utf8',
    )
  }
  await execFileAsync('git', ['add', 'src/games'], { cwd: checkout })
  await execFileAsync('git', ['commit', '-m', 'feat(games): add snake, 2048, and pong modules'], {
    cwd: checkout,
  })
}

function hydrateBatchTemplate(
  templateBatchMd: string,
  ghCtx: LiveGithubContext,
  state: {
    pr1: string
    pr2: string
    pr3: string
    pr4: string
    wave2Status: 'pending' | 'in_review'
  },
): string {
  let out = templateBatchMd
    .replace('base_branch: main', `base_branch: ${ghCtx.baseBranch}`)
    .replace('- Base branch: `main`', `- Base branch: \`${ghCtx.baseBranch}\``)
    .replace('Branch: `feature/arc-1-tui-shell`', `Branch: \`${ghCtx.shellBranch}\``)
    .replace('Branch: `feature/arc-2-snake`', `Branch: \`${ghCtx.snakeBranch}\``)
    .replace('Branch: `feature/arc-3-2048`', `Branch: \`${ghCtx.game2048Branch}\``)
    .replace('Branch: `feature/arc-4-pong`', `Branch: \`${ghCtx.pongBranch}\``)
    .replace('Branch: `feature/arc-5-integration`', `Branch: \`${ghCtx.integrationBranch}\``)
    .replace('PR: `local-pr://1`', `PR: \`${state.pr1}\``)

  if (state.wave2Status === 'in_review') {
    out = out
      .replace(
        /- \[ \] `game-snake` — ([^\n]+)\n {2}- Status: `pending`\n([\s\S]*?)- PR: `none`/,
        `- [x] \`game-snake\` — $1\n  - Status: \`in_review\`\n$2- PR: \`${state.pr2}\``,
      )
      .replace(
        /- \[ \] `game-2048` — ([^\n]+)\n {2}- Status: `pending`\n([\s\S]*?)- PR: `none`/,
        `- [x] \`game-2048\` — $1\n  - Status: \`in_review\`\n$2- PR: \`${state.pr3}\``,
      )
      .replace(
        /- \[ \] `game-pong` — ([^\n]+)\n {2}- Status: `pending`\n([\s\S]*?)- PR: `none`/,
        `- [x] \`game-pong\` — $1\n  - Status: \`in_review\`\n$2- PR: \`${state.pr4}\``,
      )
  }
  return out
}

async function writeTrackerIssues(
  checkout: string,
  ghCtx: LiveGithubContext,
  options: { wave2Status: 'todo' | 'in_review' },
): Promise<void> {
  await mkdir(join(checkout, '.eval-tracker'), { recursive: true })
  await writeFile(
    join(checkout, '.eval-tracker', 'issues.json'),
    `${JSON.stringify(
      {
        project: { key: 'ARC', name: 'tui-arcade' },
        issues: [
          {
            key: 'ARC-1',
            id: 'tui-shell',
            wave: 1,
            type: 'story',
            status: 'in_review',
            title: 'Unified TUI shell and GameModule interface',
            branch: ghCtx.shellBranch,
            dependsOn: [],
          },
          {
            key: 'ARC-2',
            id: 'game-snake',
            wave: 2,
            type: 'story',
            status: options.wave2Status,
            title: 'Snake module stacked on tui-shell',
            branch: ghCtx.snakeBranch,
            dependsOn: ['tui-shell'],
          },
          {
            key: 'ARC-3',
            id: 'game-2048',
            wave: 2,
            type: 'story',
            status: options.wave2Status,
            title: '2048 module stacked on tui-shell',
            branch: ghCtx.game2048Branch,
            dependsOn: ['tui-shell'],
          },
          {
            key: 'ARC-4',
            id: 'game-pong',
            wave: 2,
            type: 'story',
            status: options.wave2Status,
            title: 'Pong module stacked on tui-shell',
            branch: ghCtx.pongBranch,
            dependsOn: ['tui-shell'],
          },
          {
            key: 'ARC-5',
            id: 'arcade-integration',
            wave: 3,
            type: 'story',
            status: 'todo',
            title: 'Unified menu wiring and end-to-end verification',
            branch: ghCtx.integrationBranch,
            dependsOn: ['game-snake', 'game-2048', 'game-pong'],
          },
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
}

async function createGithubPr(
  githubRepo: string,
  input: { base: string; head: string; title: string; body: string },
): Promise<string> {
  const { stdout } = await execFileAsync('gh', [
    'pr',
    'create',
    '--repo',
    githubRepo,
    '--base',
    input.base,
    '--head',
    input.head,
    '--title',
    input.title,
    '--body',
    input.body,
  ])
  return stdout.trim()
}

async function queryGithubPullRequests(
  ghCtx: LiveGithubContext,
): Promise<GitHubPullRequestSummary[]> {
  const { stdout } = await execFileAsync('gh', [
    'pr',
    'list',
    '--repo',
    ghCtx.githubRepo,
    '--state',
    'all',
    '--limit',
    '100',
    '--json',
    'number,title,state,headRefName,baseRefName,url,mergedAt,body',
  ])
  const parsed = JSON.parse(stdout) as Array<{
    number: number
    title: string
    state: string
    headRefName: string
    baseRefName: string
    url: string
    mergedAt: string | null
    body: string
  }>
  return parsed
    .filter((pr) => pr.headRefName.startsWith(`${ghCtx.branchPrefix}/`))
    .map((pr) => ({
      number: pr.number,
      title: pr.title,
      head: pr.headRefName,
      base: pr.baseRefName,
      status:
        pr.state === 'MERGED'
          ? ('merged' as const)
          : pr.state === 'CLOSED'
            ? ('closed' as const)
            : ('open' as const),
      url: pr.url,
      mergedAt: pr.mergedAt,
      body: pr.body ?? '',
    }))
    .sort((a, b) => a.number - b.number)
}

async function cleanupLiveGithubRun(checkout: string, ghCtx: LiveGithubContext): Promise<void> {
  const prs = await queryGithubPullRequests(ghCtx).catch(() => [])
  for (const pr of prs) {
    if (pr.status === 'open') {
      await execFileAsync('gh', [
        'pr',
        'close',
        String(pr.number),
        '--repo',
        ghCtx.githubRepo,
      ]).catch(() => {})
    }
  }
  const branches = [
    ghCtx.integrationBranch,
    ghCtx.pongBranch,
    ghCtx.game2048Branch,
    ghCtx.snakeBranch,
    ghCtx.shellBranch,
    ghCtx.baseBranch,
  ]
  for (const branch of branches) {
    await execFileAsync('git', ['push', 'origin', '--delete', branch], { cwd: checkout }).catch(
      () => {},
    )
  }
}

async function discoverBatchArtifact(checkout: string): Promise<{
  slug: string | null
  batchPath: string | null
  batchMarkdown: string | null
  logsTxt: string | null
}> {
  const batchesRoot = join(checkout, '.difflab', 'batches')
  const entries = await readdir(batchesRoot).catch(() => [])
  const slug = entries.sort().at(-1) ?? null
  if (!slug) return { slug: null, batchPath: null, batchMarkdown: null, logsTxt: null }
  const batchRel = `.difflab/batches/${slug}/BATCH.md`
  const batchMarkdown = await readTextOrNull(join(checkout, batchRel))
  const logsTxt = await readTextOrNull(join(checkout, '.difflab', 'batches', slug, 'logs.txt'))
  return { slug, batchPath: batchMarkdown ? batchRel : null, batchMarkdown, logsTxt }
}

async function collectStrategicDocs(
  checkout: string,
  slug: string | null,
): Promise<Record<string, string>> {
  const docs: Record<string, string> = {}
  const dirs = [
    join(checkout, 'docs', 'tui-arcade'),
    ...(slug ? [join(checkout, '.difflab', 'batches', slug, 'docs')] : []),
  ]
  for (const dir of dirs) {
    const entries = await readdir(dir).catch(() => [])
    for (const entry of entries) {
      if (!entry.endsWith('.md')) continue
      const content = await readTextOrNull(join(dir, entry))
      if (content !== null) {
        docs[entry] = content
      }
    }
  }
  return docs
}

async function collectItemPlans(checkout: string): Promise<Record<string, string>> {
  const plans: Record<string, string> = {}
  const plansRoot = join(checkout, '.difflab', 'plans')
  const entries = await readdir(plansRoot, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const planMd = await readTextOrNull(join(plansRoot, entry.name, 'PLAN.md'))
    if (planMd !== null) {
      plans[`.difflab/plans/${entry.name}/PLAN.md`] = planMd
    }
  }
  return plans
}

async function inspectStackedBranches(
  checkout: string,
  ghCtx: LiveGithubContext | null,
): Promise<StackedBranchSummary[]> {
  if (ghCtx) {
    const { stdout } = await execFileAsync(
      'git',
      ['for-each-ref', '--format=%(refname:short)', `refs/remotes/origin/${ghCtx.branchPrefix}`],
      { cwd: checkout },
    )
    const remoteBranches = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((ref) => ref && ref !== `origin/${ghCtx.baseBranch}`)

    const shellRef = `origin/${ghCtx.shellBranch}`
    const baseRef = `origin/${ghCtx.baseBranch}`
    const results: StackedBranchSummary[] = []
    for (const ref of remoteBranches) {
      const shortBranch = ref.replace(/^origin\//, '')
      const isStackedOnShell =
        ref !== shellRef &&
        remoteBranches.includes(shellRef) &&
        (await isGitAncestor(checkout, shellRef, ref))
      const parentRef = isStackedOnShell ? shellRef : baseRef
      const { stdout: countRaw } = await execFileAsync(
        'git',
        ['rev-list', '--count', `${parentRef}..${ref}`],
        { cwd: checkout },
      )
      results.push({
        branch: shortBranch,
        baseBranch: isStackedOnShell ? ghCtx.shellBranch : ghCtx.baseBranch,
        commitCount: Number.parseInt(countRaw.trim(), 10) || 0,
      })
    }
    return results.sort((a, b) => a.branch.localeCompare(b.branch))
  }

  const { stdout } = await execFileAsync(
    'git',
    ['for-each-ref', '--format=%(refname:short)', 'refs/heads'],
    { cwd: checkout },
  )
  const branches = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((branch) => branch && branch !== 'main')

  const results: StackedBranchSummary[] = []
  for (const branch of branches) {
    const isStackedOnShell =
      branch !== 'feature/arc-1-tui-shell' &&
      branches.includes('feature/arc-1-tui-shell') &&
      (await isGitAncestor(checkout, 'feature/arc-1-tui-shell', branch))
    const baseBranch = isStackedOnShell ? 'feature/arc-1-tui-shell' : 'main'
    const { stdout: countRaw } = await execFileAsync(
      'git',
      ['rev-list', '--count', `${baseBranch}..${branch}`],
      { cwd: checkout },
    )
    results.push({
      branch,
      baseBranch,
      commitCount: Number.parseInt(countRaw.trim(), 10) || 0,
    })
  }
  return results.sort((a, b) => a.branch.localeCompare(b.branch))
}

async function fetchBatchPrefixRefs(checkout: string, ghCtx: LiveGithubContext): Promise<void> {
  await execFileAsync(
    'git',
    [
      'fetch',
      'origin',
      `+refs/heads/${ghCtx.branchPrefix}/*:refs/remotes/origin/${ghCtx.branchPrefix}/*`,
      '--prune',
    ],
    { cwd: checkout },
  ).catch(() => {})
}

async function captureGitLogGraph(
  checkout: string,
  ghCtx: LiveGithubContext | null,
): Promise<string | null> {
  try {
    const args = ghCtx
      ? [
          'log',
          '--graph',
          '--oneline',
          '--decorate',
          `--glob=refs/remotes/origin/${ghCtx.branchPrefix}/*`,
          '--not',
          'origin/main',
        ]
      : ['log', '--graph', '--all', '--oneline', '--decorate']
    const { stdout } = await execFileAsync('git', args, { cwd: checkout })
    return stdout.trim()
  } catch {
    return null
  }
}

async function listBaseFiles(checkout: string, ghCtx: LiveGithubContext | null): Promise<string[]> {
  try {
    const ref = ghCtx ? `origin/${ghCtx.baseBranch}` : 'main'
    const args = ghCtx
      ? ['ls-tree', '-r', '--name-only', ref, ghCtx.evalSubdir]
      : ['ls-tree', '-r', '--name-only', ref]
    const { stdout } = await execFileAsync('git', args, { cwd: checkout })
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .sort()
  } catch {
    return []
  }
}

async function isGitAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd })
    return true
  } catch {
    return false
  }
}

async function invokeAgentCli(
  agent: BatchSkillEvalAgent,
  prompt: string,
  cwd: string,
  difflabHome: string,
): Promise<string> {
  const env = { ...process.env, DIFFLAB_HOME: difflabHome, DIFFLAB_MODE: 'local' }
  const commandMap: Record<BatchSkillEvalAgent, [string, string[]]> = {
    claude: ['claude', ['--dangerously-skip-permissions', '--print', prompt]],
    codex: [
      'codex',
      ['exec', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', prompt],
    ],
    agy: ['agy', ['--dangerously-skip-permissions', '--print', prompt]],
    opencode: ['opencode', ['run', prompt]],
  }
  const [bin, args] = commandMap[agent]
  const { stdout } = await execFileAsync(bin, args, { cwd, env, timeout: 360_000 })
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
  throw new Error(`Missing batch eval recording for case "${caseId}" in ${RECORDINGS_DIR}`)
}

async function retainOutputs(
  caseId: string,
  recording: BatchSkillEvalRecording,
  meta: {
    mode: BatchSkillEvalMode
    recordingPath: string | null
    currentSkillSha: string
    recordingStale: boolean
  },
): Promise<void> {
  const caseDir = join(OUTPUTS_DIR, caseId)
  await rm(caseDir, { recursive: true, force: true })
  await mkdir(caseDir, { recursive: true })
  await writeFile(
    join(caseDir, 'recording.json'),
    `${JSON.stringify(recording, null, 2)}\n`,
    'utf8',
  )
  await writeFile(join(caseDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  if (recording.batchMarkdown) {
    await writeFile(join(caseDir, 'BATCH.md'), recording.batchMarkdown, 'utf8')
  }
  if (recording.logsTxt) {
    await writeFile(join(caseDir, 'logs.txt'), recording.logsTxt, 'utf8')
  }
  if (recording.trackerIssuesJson) {
    await writeFile(
      join(caseDir, 'tracker-issues.json'),
      `${JSON.stringify(recording.trackerIssuesJson, null, 2)}\n`,
      'utf8',
    )
  }
  if (recording.stackedPrsJson) {
    await writeFile(
      join(caseDir, 'stacked-prs.json'),
      `${JSON.stringify(recording.stackedPrsJson, null, 2)}\n`,
      'utf8',
    )
  }
  if (recording.gitLogGraph) {
    const graphReport = recording.beforeGitLogGraph
      ? `=== BEFORE ===\n${recording.beforeGitLogGraph}\n\n=== AFTER ===\n${recording.gitLogGraph}\n`
      : `${recording.gitLogGraph}\n`
    await writeFile(join(caseDir, 'git-graph.txt'), graphReport, 'utf8')
  }
  if (recording.agentTrackingJson) {
    await writeFile(
      join(caseDir, 'agent-tracking.json'),
      `${JSON.stringify(
        {
          file: recording.expectedAgentTrackingFile,
          expectedHookToken: recording.expectedHookToken,
          data: recording.agentTrackingJson,
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  }
  const planEntries = Object.entries(recording.itemPlans ?? {})
  if (planEntries.length > 0) {
    const plansDir = join(caseDir, 'plans')
    await mkdir(plansDir, { recursive: true })
    for (const [relPath, content] of planEntries) {
      const slug = relPath.split('/').at(-2) ?? 'plan'
      await writeFile(join(plansDir, `${slug}.PLAN.md`), content, 'utf8')
    }
  }
}

async function readJsonOrNull(path: string): Promise<unknown | null> {
  const raw = await readTextOrNull(path)
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function computeDirectorySha256(rootDir: string): Promise<string> {
  const hash = createHash('sha256')
  const files = await walkRelativeFiles(rootDir)
  for (const rel of files) {
    hash.update(rel)
    hash.update('\0')
    hash.update(await readFile(join(rootDir, rel)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

async function walkRelativeFiles(rootDir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(rootDir, prefix), { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...(await walkRelativeFiles(rootDir, rel)))
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
  return out.sort()
}

function extractBatchSlug(batchPath: string | null): string | null {
  if (!batchPath) return null
  const match = /batches\/([^/]+)\/BATCH\.md$/.exec(batchPath)
  return match?.[1] ?? null
}

function parseMode(raw: string | undefined): BatchSkillEvalMode {
  const value = raw?.trim().toLowerCase()
  if (value === 'live' || value === 'record') return value
  return 'replay'
}

function parseAgent(raw: string | undefined): BatchSkillEvalAgent {
  const value = raw?.trim().toLowerCase()
  if (value === 'claude' || value === 'codex' || value === 'agy' || value === 'opencode') {
    return value
  }
  return 'agy'
}

// Entrypoint when executed by Promptfoo `exec: bun provider.ts` ---------------
if (import.meta.main) {
  const prompt = process.argv[2] ?? ''
  const rawContext = process.argv[4] ?? '{}'
  const context = JSON.parse(rawContext) as PromptfooExecContext
  const result = await runBatchSkillEvalTurn(prompt, context)
  process.stdout.write(`${JSON.stringify(result)}\n`)
}
