import { cp, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { Database } from 'bun:sqlite'
import { loadDifflabConfig } from 'difflab-config'
import { DifflabDb, FlowRunModel, LOCAL_ORGANIZATION_ID } from 'difflab-db'
import {
  parseArtifactMarkdownMeta,
  serializeYamlFrontmatter,
  splitLeadingFrontmatter,
} from 'difflab-templates'

// Constants -------------------------------------------------------------------
const LIVE_DIFFLAB_HOME = resolve(homedir(), '.difflab')
const CODEVOYANT_DIR = resolve(homedir(), '.codevoyant')
const DIFFPI_PROJECTS_DIR = resolve(homedir(), '.difflab', 'diffpi', 'projects')

const PR_URL_PATTERN =
  /https:\/\/(?:github\.com\/[^\s"'`)>,]+\/pull\/\d+|gitlab\.com\/[^\s"'`)>,]+\/-\/merge_requests\/\d+)/i
const PR_NUMBER_PATTERN = /\b(?:PR|MR)\s*#(\d+)\b/i
const LINEAR_KEY_PATTERN = /(?:^|[^a-z0-9])((?:DIFF|CLO|HYPE|READ|OH)-\d+)\b/i
const DIFFPI_TEST_DIR_PATTERN = /^(?:repo|t|ctx-mode|tmp|test)-/i
const SIDE_PROJECT_WORKSPACE_KEYS = ['MMDTOIMG', 'DRAWIOTOIMG', 'TREX'] as const

/** Explicit repo-name -> Difflab workspace + canonical repoSlug mapping for legacy stores. */
const LEGACY_REPO_MAP: Readonly<
  Record<string, { workspaceKey: string; repoSlug: string; legacyAlias?: string }>
> = {
  codevoyant: { workspaceKey: 'DIFFLAB', repoSlug: 'github.com--cloudvoyant--codevoyant' },
  diffspec: { workspaceKey: 'DIFFLAB', repoSlug: 'github.com--cloudvoyant--diffspec' },
  diffbook: { workspaceKey: 'DIFFLAB', repoSlug: 'github.com--difflab-io--diffbook' },
  diffwiki: { workspaceKey: 'DIFFLAB', repoSlug: 'github.com--difflab-io--diffwiki' },
  difflab: { workspaceKey: 'DIFFLAB', repoSlug: 'github.com--difflab-io--difflab' },
  diffpi: { workspaceKey: 'DIFFLAB', repoSlug: 'github.com--difflab-io--diffpi' },
  pizen: {
    workspaceKey: 'DIFFLAB',
    repoSlug: 'github.com--difflab-io--diffpi',
    legacyAlias: 'pizen -> diffpi',
  },
  diffvim: { workspaceKey: 'DIFFLAB', repoSlug: 'github.com--difflab-io--diffvim' },
  cloudcn: {
    workspaceKey: 'CVO',
    repoSlug: 'github.com--cloudvoyant--helical-ui',
    legacyAlias: 'cloudcn -> helical-ui',
  },
  helix: {
    workspaceKey: 'CVO',
    repoSlug: 'github.com--cloudvoyant--helical-ui',
    legacyAlias: 'helix -> helical-ui',
  },
  'helical-ui': { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--helical-ui' },
  cloudvoyant: { workspaceKey: 'CVO', repoSlug: 'github.com--skapoor8--cloudvoyant' },
  'cloudvoyant-io': { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--cloudvoyant.io' },
  wicn: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--wicn' },
  neostart: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--neostart' },
  neokit: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--neokit' },
  'mise-lib-template': {
    workspaceKey: 'CVO',
    repoSlug: 'github.com--cloudvoyant--mise-lib-template',
  },
  'mise-app-template': {
    workspaceKey: 'CVO',
    repoSlug: 'github.com--cloudvoyant--mise-app-template',
  },
  'core-infra': { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--core-infra' },
  astral: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--astral' },
  lore: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--lore' },
  mnemonic: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--mnemonic' },
  skills: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--skills' },
  spec: { workspaceKey: 'CVO', repoSlug: 'github.com--cloudvoyant--spec' },
  premise: { workspaceKey: 'PREMISE', repoSlug: 'github.com--cloudvoyant--premise' },
  'premise-bun': { workspaceKey: 'PREMISE', repoSlug: 'github.com--cloudvoyant--premise-bun' },
  'premise-cargo': { workspaceKey: 'PREMISE', repoSlug: 'github.com--cloudvoyant--premise-cargo' },
  readership: { workspaceKey: 'READ', repoSlug: 'github.com--cloudvoyant--readership' },
  'raycast-snippets': {
    workspaceKey: 'SIDE',
    repoSlug: 'github.com--skapoor8--raycast-snippets',
  },
  'agent-memory-benchmarks': {
    workspaceKey: 'SIDE',
    repoSlug: 'github.com--skapoor8--agent-memory-benchmarks',
  },
  zds: { workspaceKey: 'SIDE', repoSlug: 'github.com--skapoor8--zds' },
  'cs7295-gpu-hardware-and-software': {
    workspaceKey: 'GATECH',
    repoSlug: 'github.com--skapoor8--cs7295-gpu-hardware-and-software',
  },
}

// Types -----------------------------------------------------------------------
type LegacyMapping = {
  workspaceKey: string
  repoSlug: string
  legacyAlias?: string
}

type ImportStats = {
  codevoyantFlowsImported: number
  codevoyantPreFlowSpecsImported: number
  codevoyantFlowsSkipped: number
  codevoyantPlansImported: number
  diffpiPlansImported: number
  workspacesEnsured: number
  remotesEnsured: number
}

// API -------------------------------------------------------------------------
async function main(): Promise<void> {
  const allowLive = process.argv.includes('--allow-live')
  const config = loadDifflabConfig()
  const targetRoot = resolve(config.paths.root)

  if (targetRoot === LIVE_DIFFLAB_HOME && !allowLive) {
    throw new Error(
      `Refusing to mutate live ${LIVE_DIFFLAB_HOME} without --allow-live. Run via mise (DIFFLAB_HOME=.tmp/difflab-home).`,
    )
  }

  const projectsRoot = config.paths.workspaces
  await mkdir(projectsRoot, { recursive: true })

  const stats: ImportStats = {
    codevoyantFlowsImported: 0,
    codevoyantPreFlowSpecsImported: 0,
    codevoyantFlowsSkipped: 0,
    codevoyantPlansImported: 0,
    diffpiPlansImported: 0,
    workspacesEnsured: 0,
    remotesEnsured: 0,
  }

  const touchedTargets = new Map<string, Set<string>>()
  const recordTarget = (wsKey: string, repoSlug: string) => {
    let set = touchedTargets.get(wsKey)
    if (!set) {
      set = new Set<string>()
      touchedTargets.set(wsKey, set)
    }
    set.add(repoSlug)
  }

  await importCodevoyantArtifacts(projectsRoot, stats, recordTarget)
  await importDiffpiPlans(projectsRoot, stats, recordTarget)
  await consolidateSideProjectDirs(projectsRoot, recordTarget)

  const db = await DifflabDb.open({ mode: 'local', stateDir: targetRoot })
  try {
    await ensureWorkspacesAndRemotes(db, touchedTargets, stats)
  } finally {
    await db.close()
  }
  consolidateSideProjectDbRows(config.paths.database)

  console.log(
    [
      `Imported legacy artifacts into ${targetRoot}:`,
      `${stats.codevoyantFlowsImported} ~/.codevoyant flows (${stats.codevoyantFlowsSkipped} skipped),`,
      `${stats.codevoyantPreFlowSpecsImported} Mar–Jun ~/.codevoyant /spec runs,`,
      `${stats.codevoyantPlansImported} ~/.codevoyant plans,`,
      `${stats.diffpiPlansImported} ~/.difflab/diffpi plans.`,
      `Ensured ${stats.workspacesEnsured} workspaces and ${stats.remotesEnsured} remotes.`,
    ].join(' '),
  )
}

// Helpers ---------------------------------------------------------------------
function resolveMapping(rawRepoName: string): LegacyMapping | null {
  const key = rawRepoName.trim().toLowerCase()
  const explicit = LEGACY_REPO_MAP[key]
  if (explicit) return explicit
  if (/^cs-?\d{3,4}\b/.test(key)) {
    return {
      workspaceKey: 'GATECH',
      repoSlug: `github.com--skapoor8--${key}`,
    }
  }
  return null
}

function normalizeLegacyStatus(raw: string | null): {
  status: 'Completed' | 'Running' | 'Failed' | 'Cancelled'
  note: string | null
} {
  if (!raw || !raw.trim()) {
    return { status: 'Completed', note: 'Missing status in progress.md (defaulted to Completed)' }
  }
  const trimmed = raw.trim()
  const lower = trimmed.toLowerCase()
  if (lower === 'complete' || lower === 'completed' || lower === 'done') {
    return { status: 'Completed', note: null }
  }
  if (
    lower.startsWith('complete') ||
    lower.startsWith('stopped') ||
    lower.startsWith('review complete') ||
    lower.startsWith('paused')
  ) {
    return {
      status: 'Completed',
      note: `Legacy status "${trimmed.slice(0, 80)}" normalized to Completed`,
    }
  }
  if (lower.startsWith('fail') || lower.startsWith('error') || lower.startsWith('blocked')) {
    return { status: 'Failed', note: `Legacy status "${trimmed.slice(0, 80)}"` }
  }
  if (lower.startsWith('cancel')) {
    return { status: 'Cancelled', note: `Legacy status "${trimmed.slice(0, 80)}"` }
  }
  if (lower.startsWith('active')) {
    return {
      status: 'Running',
      note:
        trimmed.length > 10
          ? `Legacy status "${trimmed.slice(0, 80)}" normalized to Running`
          : 'Legacy status Active (no completion marker recorded)',
    }
  }
  return {
    status: 'Completed',
    note: `Legacy status "${trimmed.slice(0, 80)}" normalized to Completed`,
  }
}

function parseTimestampFromInstance(name: string): string | null {
  const m = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/i.exec(name)
  if (!m) return null
  const [, yyyy, mm, dd, hh, mi, ss] = m
  const iso = `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}.000Z`
  return Number.isNaN(Date.parse(iso)) ? null : iso
}

function formatSlugDatePrefix(iso: string): string {
  const d = new Date(iso)
  const yy = String(d.getUTCFullYear()).slice(-2)
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  return `${yy}${mm}${dd}`
}

function sanitizeSlugPart(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function inferPrUrl(text: string, repoSlug: string): string | null {
  const explicit = PR_URL_PATTERN.exec(text)
  if (explicit?.[0]) return explicit[0]
  const numMatch = PR_NUMBER_PATTERN.exec(text)
  if (numMatch?.[1] && repoSlug.startsWith('github.com--')) {
    const [, owner, repo] = repoSlug.split('--')
    if (owner && repo) {
      return `https://github.com/${owner}/${repo}/pull/${numMatch[1]}`
    }
  }
  return null
}

function convertProgressSteps(progressMd: string): {
  steps: string[]
  total: number
  done: number
} {
  const steps: string[] = []
  let done = 0
  for (const line of progressMd.split(/\r?\n/)) {
    const m = /^\s*(\d+)\.\s*\[([ xX])\]\s*(.+)$/.exec(line)
    if (!m) continue
    const checked = m[2]?.toLowerCase() === 'x'
    if (checked) done += 1
    steps.push(`- [${checked ? 'x' : ' '}] ${m[1]}. ${m[3]?.trim() ?? ''}`)
  }
  return { steps, total: steps.length, done }
}

async function findRunMdDirs(rootDir: string, out: string[] = []): Promise<string[]> {
  if (!(await isDir(rootDir))) return out
  const entries = await safeReaddir(rootDir)
  for (const name of entries) {
    if (name === 'worktrees' || name === 'node_modules' || name === '.git') continue
    const full = join(rootDir, name)
    if (name === 'run.md') {
      out.push(rootDir)
    } else if (await isDir(full)) {
      await findRunMdDirs(full, out)
    }
  }
  return out
}

const PRE_FLOW_CUTOFF_MS = Date.parse('2026-07-09T00:00:00.000Z')
const INLINE_ISO_DATE_PATTERN = /\b(202[56]-\d{2}-\d{2})\b/

function wrapImportedPlan(
  content: string,
  meta: {
    importedFrom: string
    legacySource: string
    legacyRepo: string
    legacySlug: string
    legacyDate: string
  },
): string {
  const importedAt = new Date().toISOString()
  const split = splitLeadingFrontmatter(content)
  const parsedMeta = parseArtifactMarkdownMeta(content, meta.legacySlug)
  const frontmatter: Record<string, unknown> = {
    ...split.rawFrontmatter,
    ...(parsedMeta.title ? { title: parsedMeta.title } : {}),
    ...(parsedMeta.status && !split.rawFrontmatter?.status ? { status: parsedMeta.status } : {}),
    imported: true,
    imported_from: meta.importedFrom,
    legacy_source: meta.legacySource,
    legacy_repo: meta.legacyRepo,
    legacy_slug: meta.legacySlug,
    legacy_date: meta.legacyDate,
    imported_at: importedAt,
  }
  const note = `> [!NOTE] Imported from legacy \`${meta.legacySource}\`.`
  const body = split.hasFrontmatter ? split.body.replace(/^\r?\n/, '') : content
  return serializeYamlFrontmatter(frontmatter, `${note}\n\n${body}`)
}

function buildCodevoyantRunCompatNotes(input: {
  relRunPath: string
  mapping: RepoMapping
  statusNote: string | null
  branch: string | null
  prUrl: string | null
  total: number
  done: number
  status: string
  startedIso: string
  endedIso: string
}): string[] {
  const notes: string[] = [
    input.relRunPath.startsWith('runs/')
      ? 'Converted from early ~/.codevoyant runs/ layout'
      : 'Converted from legacy ~/.codevoyant run.md/progress.md',
  ]
  if (input.relRunPath.includes('/archive/')) notes.push('Archived prior attempt/retry')
  if (input.mapping.legacyAlias) notes.push(`Repo mapped (${input.mapping.legacyAlias})`)
  if (input.statusNote) notes.push(input.statusNote)
  if (!input.branch) notes.push('No branch recorded in run.md')
  if (!input.prUrl) notes.push('No PR link in legacy artifact')
  if (input.total > 0 && input.done < input.total && input.status === 'Completed') {
    notes.push(`${input.done}/${input.total} steps checked (remaining steps skipped/deferred)`)
  }
  if (input.endedIso === input.startedIso) {
    notes.push('No step log timestamps (duration unavailable)')
  }
  return notes
}

async function importCodevoyantRunDir(input: {
  repoName: string
  repoPath: string
  runDir: string
  mapping: RepoMapping
  projectsRoot: string
  stats: ImportStats
  recordTarget: (wsKey: string, repoSlug: string) => void
}): Promise<void> {
  const { repoName, repoPath, runDir, mapping, projectsRoot, stats, recordTarget } = input
  const relRunPath = runDir.slice(repoPath.length + 1)
  const flowDirName = relRunPath.replace(/^(?:flows|runs)\//, '')
  const runMdPath = join(runDir, 'run.md')
  const runMd = await safeRead(runMdPath)
  if (!runMd) return

  const progressPath = join(runDir, 'progress.md')
  const contextPath = join(runDir, 'context.md')
  const progressMd = (await safeRead(progressPath)) ?? ''
  const contextMd = (await safeRead(contextPath)) ?? ''
  const combinedText = `${runMd}\n${progressMd}\n${contextMd}`

  const rawSlug = /^slug:\s*(.+)$/m.exec(runMd)?.[1]?.trim()
  const inferredFromDir = flowDirName.split(/[/-]/)[0] || 'autospec'
  const flowName = FlowRunModel.normalizeFlowName(rawSlug || inferredFromDir)

  const rawStarted = /^started:\s*(\S+)/m.exec(runMd)?.[1]?.trim()
  const runStat = await stat(runMdPath).catch(() => null)
  const progStat = await stat(progressPath).catch(() => null)
  const startedIso =
    rawStarted && !Number.isNaN(Date.parse(rawStarted))
      ? new Date(rawStarted).toISOString()
      : (parseTimestampFromInstance(flowDirName) ??
        runStat?.mtime.toISOString() ??
        new Date().toISOString())
  const endedIso =
    progStat && progStat.mtime.getTime() > Date.parse(startedIso)
      ? progStat.mtime.toISOString()
      : startedIso

  const rawBranch = /^branch:\s*(.*)$/m.exec(runMd)?.[1]?.trim() ?? ''
  const branch =
    rawBranch && rawBranch !== 'none' && rawBranch !== 'auto' && !rawBranch.startsWith('<')
      ? rawBranch
      : null
  const specSlug = /^spec-slug:\s*(.*)$/m.exec(runMd)?.[1]?.trim() || null

  const rawStatus = /^Status:\s*(.+)$/m.exec(progressMd)?.[1]?.trim() ?? null
  const { status, note: statusNote } = normalizeLegacyStatus(rawStatus)
  const { steps, total, done } = convertProgressSteps(progressMd)

  const prUrl = inferPrUrl(combinedText, mapping.repoSlug)
  const issueRef = LINEAR_KEY_PATTERN.exec(combinedText)?.[1]?.toUpperCase() ?? null

  const compatNotes = buildCodevoyantRunCompatNotes({
    relRunPath,
    mapping,
    statusNote,
    branch,
    prUrl,
    total,
    done,
    status,
    startedIso,
    endedIso,
  })

  const datePrefix = formatSlugDatePrefix(startedIso)
  const cleanDirSlug = sanitizeSlugPart(flowDirName.replaceAll('/', '-')).slice(0, 68)
  const targetFlowDir = join(
    projectsRoot,
    mapping.workspaceKey,
    mapping.repoSlug,
    'flows',
    `${datePrefix}-cv-${cleanDirSlug}`,
  )
  const targetFlowMd = join(targetFlowDir, 'FLOW.md')

  const flowFrontmatter: Record<string, unknown> = {
    title: `Flow run: ${flowName}`,
    flow: flowName,
    status,
    started: startedIso,
    ended: endedIso,
    ...(branch ? { branch } : {}),
    ...(specSlug ? { spec_slug: specSlug } : {}),
    ...(issueRef ? { issue: issueRef } : {}),
    ...(prUrl ? { pr: prUrl } : {}),
    imported: true,
    imported_from: 'codevoyant',
    legacy_source: `~/.codevoyant/${repoName}/${relRunPath}`,
    compatibility_notes: compatNotes,
  }
  const bodyLines: string[] = [
    `# Flow run: ${flowName}`,
    '',
    `> [!NOTE] Imported from legacy \`~/.codevoyant\`. Legacy metadata was normalized to Difflab \`FLOW.md\` YAML frontmatter; see \`compatibility_notes\`.`,
    '',
    '## Steps',
    '',
    ...(steps.length > 0 ? steps : ['- [x] 1. Legacy run recorded without step checklist']),
    '',
  ]

  await mkdir(targetFlowDir, { recursive: true })
  await writeFile(
    targetFlowMd,
    serializeYamlFrontmatter(flowFrontmatter, bodyLines.join('\n')),
    'utf8',
  )
  const flowTs = new Date(endedIso)
  await utimes(targetFlowMd, flowTs, flowTs).catch(() => undefined)
  await utimes(targetFlowDir, flowTs, flowTs).catch(() => undefined)
  recordTarget(mapping.workspaceKey, mapping.repoSlug)
  stats.codevoyantFlowsImported += 1
}

async function importCodevoyantPlanDir(input: {
  repoName: string
  planContainer: string
  slugDir: string
  fullDir: string
  mapping: RepoMapping
  projectsRoot: string
  seenPreFlowSlugs: Set<string>
  stats: ImportStats
  recordTarget: (wsKey: string, repoSlug: string) => void
}): Promise<void> {
  const {
    repoName,
    planContainer,
    slugDir,
    fullDir,
    mapping,
    projectsRoot,
    seenPreFlowSlugs,
    stats,
    recordTarget,
  } = input
  const planPath =
    (await safeRead(join(fullDir, 'plan.md'))) !== null
      ? join(fullDir, 'plan.md')
      : (await safeRead(join(fullDir, 'PLAN.md'))) !== null
        ? join(fullDir, 'PLAN.md')
        : null
  if (!planPath) return
  const content = await safeRead(planPath)
  if (!content) return

  const planStat = await stat(planPath).catch(() => null)
  const inlineDate = INLINE_ISO_DATE_PATTERN.exec(content)?.[1]
  const planDateIso = inlineDate
    ? `${inlineDate}T12:00:00.000Z`
    : (planStat?.mtime.toISOString() ?? new Date().toISOString())

  const cleanSlug = sanitizeSlugPart(slugDir).replace(/^\d{6}-/, '')
  const planDatePrefix = formatSlugDatePrefix(planDateIso)
  const targetPlanDir = join(
    projectsRoot,
    mapping.workspaceKey,
    mapping.repoSlug,
    'plans',
    `${planDatePrefix}-cv-${cleanSlug}`,
  )
  const targetPlanPath = join(targetPlanDir, 'PLAN.md')
  const wrappedPlan = wrapImportedPlan(content, {
    importedFrom: 'codevoyant',
    legacySource: `~/.codevoyant/${repoName}/${planContainer}/${slugDir}/${basename(planPath)}`,
    legacyRepo: repoName,
    legacySlug: slugDir,
    legacyDate: planDateIso,
  })
  await mkdir(targetPlanDir, { recursive: true })
  await writeFile(targetPlanPath, wrappedPlan, 'utf8')
  const planTs = new Date(planDateIso)
  await utimes(targetPlanPath, planTs, planTs).catch(() => undefined)
  await utimes(targetPlanDir, planTs, planTs).catch(() => undefined)
  recordTarget(mapping.workspaceKey, mapping.repoSlug)
  stats.codevoyantPlansImported += 1

  if (seenPreFlowSlugs.has(cleanSlug)) return
  const execLogPath = join(fullDir, 'execution-log.md')
  const execLog = (await safeRead(execLogPath)) ?? ''
  const hasImplDir = await isDir(join(fullDir, 'implementation'))
  const execStat = await stat(execLogPath).catch(() => null)

  const execInlineDate = INLINE_ISO_DATE_PATTERN.exec(execLog)?.[1]
  const startedIso =
    inlineDate || execInlineDate ? `${inlineDate ?? execInlineDate}T12:00:00.000Z` : planDateIso
  if (Date.parse(startedIso) >= PRE_FLOW_CUTOFF_MS) return

  seenPreFlowSlugs.add(cleanSlug)
  const wasExecuted = Boolean(execLog.trim()) || hasImplDir
  const flowName = wasExecuted ? 'autospec' : 'autoplan'
  const combined = `${content}\n${execLog}`
  const prUrl = inferPrUrl(combined, mapping.repoSlug)
  const issueRef = LINEAR_KEY_PATTERN.exec(combined)?.[1]?.toUpperCase() ?? null
  const branchMatch =
    /\bbranch\s*[:=`]+\s*["'`]?([a-zA-Z0-9._/-]+)["'`]?/i.exec(combined)?.[1]?.trim() ?? null
  const branch =
    branchMatch && branchMatch !== 'main' && branchMatch !== 'master' ? branchMatch : null
  const endedIso =
    execStat && execStat.mtime.getTime() > Date.parse(startedIso)
      ? execStat.mtime.toISOString()
      : startedIso

  const compatNotes: string[] = [
    `Pre-flow ~/.codevoyant/${planContainer} artifact (Mar–Jun 2026) shaped as ${flowName}`,
  ]
  if (mapping.legacyAlias) compatNotes.push(`Repo mapped (${mapping.legacyAlias})`)
  if (!wasExecuted) compatNotes.push('No execution-log.md found (classified as autoplan)')
  if (!prUrl) compatNotes.push('No PR link in legacy spec')
  if (endedIso === startedIso) compatNotes.push('No step log timestamps (duration unavailable)')

  const datePrefix = formatSlugDatePrefix(startedIso)
  const targetFlowDir = join(
    projectsRoot,
    mapping.workspaceKey,
    mapping.repoSlug,
    'flows',
    `${datePrefix}-cvspec-${cleanSlug.slice(0, 56)}`,
  )
  const preFlowFrontmatter: Record<string, unknown> = {
    title: `Flow run: ${flowName}`,
    flow: flowName,
    status: 'Completed',
    started: startedIso,
    ended: endedIso,
    ...(branch ? { branch } : {}),
    spec_slug: slugDir,
    ...(issueRef ? { issue: issueRef } : {}),
    ...(prUrl ? { pr: prUrl } : {}),
    imported: true,
    imported_from: 'codevoyant',
    legacy_source: `~/.codevoyant/${repoName}/${planContainer}/${slugDir}`,
    compatibility_notes: compatNotes,
  }
  const flowBodyLines: string[] = [
    `# Flow run: ${flowName}`,
    '',
    `> [!NOTE] Imported from pre-flow legacy \`~/.codevoyant/${repoName}/${planContainer}/${slugDir}\` (Mar–Jun 2026).`,
    '',
    '## Steps',
    '',
    '- [x] 1. /spec new (legacy plan.md)',
    ...(wasExecuted ? ['- [x] 2. /spec go (legacy execution-log / implementation)'] : []),
    '',
  ]
  await mkdir(targetFlowDir, { recursive: true })
  const preFlowMdPath = join(targetFlowDir, 'FLOW.md')
  await writeFile(
    preFlowMdPath,
    serializeYamlFrontmatter(preFlowFrontmatter, flowBodyLines.join('\n')),
    'utf8',
  )
  const preFlowTs = new Date(endedIso)
  await utimes(preFlowMdPath, preFlowTs, preFlowTs).catch(() => undefined)
  await utimes(targetFlowDir, preFlowTs, preFlowTs).catch(() => undefined)
  stats.codevoyantPreFlowSpecsImported += 1
}

async function importCodevoyantArtifacts(
  projectsRoot: string,
  stats: ImportStats,
  recordTarget: (wsKey: string, repoSlug: string) => void,
): Promise<void> {
  const repoEntries = await safeReaddir(CODEVOYANT_DIR)
  for (const repoName of repoEntries) {
    if (
      repoName === '.git' ||
      repoName === 'legacy' ||
      repoName === 'flows' ||
      repoName === 'projects' ||
      repoName.startsWith('.')
    ) {
      continue
    }
    const repoPath = join(CODEVOYANT_DIR, repoName)
    if (!(await isDir(repoPath))) continue

    const mapping = resolveMapping(repoName)
    if (!mapping) continue

    const runDirs = [
      ...(await findRunMdDirs(join(repoPath, 'flows'))),
      ...(await findRunMdDirs(join(repoPath, 'runs'))),
    ]
    for (const runDir of runDirs) {
      await importCodevoyantRunDir({
        repoName,
        repoPath,
        runDir,
        mapping,
        projectsRoot,
        stats,
        recordTarget,
      })
    }

    const seenPreFlowSlugs = new Set<string>()
    for (const planContainer of ['spec', 'specs', 'plans']) {
      const containerPath = join(repoPath, planContainer)
      if (!(await isDir(containerPath))) continue
      const entries = await safeReaddir(containerPath)
      for (const slugDir of entries) {
        const fullDir = join(containerPath, slugDir)
        if (!(await isDir(fullDir))) continue
        await importCodevoyantPlanDir({
          repoName,
          planContainer,
          slugDir,
          fullDir,
          mapping,
          projectsRoot,
          seenPreFlowSlugs,
          stats,
          recordTarget,
        })
      }
    }
  }
}

async function importDiffpiPlans(
  projectsRoot: string,
  stats: ImportStats,
  recordTarget: (wsKey: string, repoSlug: string) => void,
): Promise<void> {
  const entries = await safeReaddir(DIFFPI_PROJECTS_DIR)
  for (const dirName of entries) {
    if (DIFFPI_TEST_DIR_PATTERN.test(dirName)) continue
    const projectDir = join(DIFFPI_PROJECTS_DIR, dirName)
    if (!(await isDir(projectDir))) continue

    // Directory format: `<repoName>-<12hex>` (for example `premise-cargo-c05d9edef6c8`)
    const repoName = dirName.replace(/-[0-9a-f]{12}$/i, '')
    const mapping = resolveMapping(repoName)
    if (!mapping) continue

    const planRoot = join(projectDir, 'plan')
    if (!(await isDir(planRoot))) continue
    const planSlugs = await safeReaddir(planRoot)
    for (const slug of planSlugs) {
      if (slug === 'example') continue
      const srcPath = join(planRoot, slug, 'PLAN.md')
      const content = await safeRead(srcPath)
      if (!content) continue

      const srcStat = await stat(srcPath).catch(() => null)
      const slugDateMatch = /^(\d{2})(\d{2})(\d{2})-/.exec(slug)
      const slugIsoDate = slugDateMatch
        ? `20${slugDateMatch[1]}-${slugDateMatch[2]}-${slugDateMatch[3]}T12:00:00.000Z`
        : null
      const inlineDate = INLINE_ISO_DATE_PATTERN.exec(content)?.[1]
      const legacyDate =
        slugIsoDate ??
        (inlineDate
          ? `${inlineDate}T12:00:00.000Z`
          : (srcStat?.mtime.toISOString() ?? new Date().toISOString()))
      const datePrefix = formatSlugDatePrefix(legacyDate)
      const slugBody = sanitizeSlugPart(slug).replace(/^\d{6}-/, '')
      const targetPlanDir = join(
        projectsRoot,
        mapping.workspaceKey,
        mapping.repoSlug,
        'plans',
        `${datePrefix}-diffpi-${slugBody}`,
      )
      const targetPlanPath = join(targetPlanDir, 'PLAN.md')
      const wrappedPlan = wrapImportedPlan(content, {
        importedFrom: 'diffpi',
        legacySource: `~/.difflab/diffpi/projects/${dirName}/plan/${slug}/PLAN.md`,
        legacyRepo: repoName,
        legacySlug: slug,
        legacyDate,
      })
      await mkdir(targetPlanDir, { recursive: true })
      await writeFile(targetPlanPath, wrappedPlan, 'utf8')
      const diffpiTs = new Date(legacyDate)
      await utimes(targetPlanPath, diffpiTs, diffpiTs).catch(() => undefined)
      await utimes(targetPlanDir, diffpiTs, diffpiTs).catch(() => undefined)
      recordTarget(mapping.workspaceKey, mapping.repoSlug)
      stats.diffpiPlansImported += 1
    }
  }
}

async function consolidateSideProjectDirs(
  projectsRoot: string,
  recordTarget: (wsKey: string, repoSlug: string) => void,
): Promise<void> {
  for (const oldKey of SIDE_PROJECT_WORKSPACE_KEYS) {
    const oldWsDir = join(projectsRoot, oldKey)
    if (!(await isDir(oldWsDir))) continue
    const repos = await safeReaddir(oldWsDir)
    for (const repoSlug of repos) {
      const srcRepoDir = join(oldWsDir, repoSlug)
      if (!(await isDir(srcRepoDir))) continue
      const dstRepoDir = join(projectsRoot, 'SIDE', repoSlug)
      await mkdir(join(projectsRoot, 'SIDE'), { recursive: true })
      await cp(srcRepoDir, dstRepoDir, { recursive: true, force: true })
      recordTarget('SIDE', repoSlug)
    }
    await rm(oldWsDir, { recursive: true, force: true })
  }
}

function consolidateSideProjectDbRows(dbPath: string): void {
  const sqlite = new Database(dbPath)
  try {
    const sideWs = sqlite
      .query<{ id: string }, []>("SELECT id FROM workspaces WHERE key = 'SIDE' LIMIT 1")
      .get()
    if (!sideWs) return

    for (const oldKey of SIDE_PROJECT_WORKSPACE_KEYS) {
      // Move git_remotes and delete stale flow_runs under oldKey (backfillLocalFlowRuns will insert fresh ones under SIDE)
      sqlite
        .prepare(
          'UPDATE git_remotes SET workspace_id = ?, workspace_key = ? WHERE workspace_key = ?',
        )
        .run(sideWs.id, 'SIDE', oldKey)
      sqlite
        .prepare(
          'DELETE FROM flow_run_model_usage WHERE flow_run_id IN (SELECT id FROM flow_runs WHERE workspace_key = ?)',
        )
        .run(oldKey)
      sqlite.prepare('DELETE FROM flow_runs WHERE workspace_key = ?').run(oldKey)
      sqlite.prepare('DELETE FROM workspaces WHERE key = ?').run(oldKey)
    }
  } finally {
    sqlite.close()
  }
}

async function ensureWorkspacesAndRemotes(
  db: DifflabDb,
  touchedTargets: ReadonlyMap<string, ReadonlySet<string>>,
  stats: ImportStats,
): Promise<void> {
  const actor = { organizationId: LOCAL_ORGANIZATION_ID, userId: null }
  const existing = await db.workspaces.listWorkspaces(actor)
  const wsByKey = new Map(existing.map((ws) => [ws.key, ws]))

  for (const [wsKey, repoSlugs] of touchedTargets.entries()) {
    let ws = wsByKey.get(wsKey)
    if (!ws) {
      const displayName =
        wsKey === 'READ'
          ? 'Readership'
          : wsKey === 'GATECH'
            ? 'Georgia Tech'
            : wsKey === 'SIDE'
              ? 'Side Projects'
              : wsKey
      ws = await db.workspaces.createWorkspace(wsKey, displayName, [], actor)
      wsByKey.set(wsKey, ws)
      stats.workspacesEnsured += 1
    }
    const existingSlugs = new Set((ws.gitRemotes ?? []).map((r) => r.slug))
    for (const repoSlug of repoSlugs) {
      if (existingSlugs.has(repoSlug)) continue
      const parts = repoSlug.split('--')
      if (parts.length !== 3) continue
      const remoteUrl = `https://${parts[0]}/${parts[1]}/${parts[2]}.git`
      try {
        await db.gitRemotes.linkGitRemoteToWorkspace(wsKey, remoteUrl, actor)
        existingSlugs.add(repoSlug)
        stats.remotesEnsured += 1
      } catch {
        // Ignore if already linked to another workspace
      }
    }
  }
}

async function safeReaddir(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath)
  } catch {
    return []
  }
}

async function isDir(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isDirectory()
  } catch {
    return false
  }
}

async function safeRead(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

await main()
