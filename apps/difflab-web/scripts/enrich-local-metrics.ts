import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { loadDifflabConfig } from 'difflab-config'
import {
  backfillLocalFlowRuns,
  DifflabDb,
  FlowRunModel,
  LOCAL_ORGANIZATION_ID,
  ModelPricingCatalogModel,
} from 'difflab-db'
import { normalizeHarnessName, shortModelName } from '../src/lib/components/metrics/identity.js'

// Constants -------------------------------------------------------------------
const AGY_BRAIN_DIR = join(homedir(), '.gemini', 'antigravity-cli', 'brain')
const CLAUDE_PROJECTS_DIR = join(homedir(), '.claude', 'projects')
const CLAUDE_HISTORY_FILE = join(homedir(), '.claude', 'history.jsonl')
const CLAUDE_STATE_FILE = join(homedir(), '.claude.json')
const CLAUDE_BACKUPS_DIR = join(homedir(), '.claude', 'backups')
const CODEX_SESSIONS_DIR = join(homedir(), '.codex', 'sessions')
const CODEX_STATE_DB = join(homedir(), '.codex', 'state_5.sqlite')
const OPENCODE_DB = join(homedir(), '.local', 'share', 'opencode', 'opencode.db')
const PI_SESSIONS_DIR = join(homedir(), '.pi', 'agent', 'sessions')
const FIX_PR_TITLE_PATTERN = /^(fix|bugfix|hotfix|revert)\b|\brevert\b|\bbug\b/i
const LINEAR_KEY_PATTERN = /(?:^|[^a-z0-9])((?:DIFF|CLO|HYPE|READ|OH)-\d+)\b/i
const OPENROUTER_MODEL_PATTERN =
  /((?:anthropic|openai|google|x-ai|deepseek|meta-llama)\/[a-zA-Z0-9._-]+)/g
const LEGACY_REPO_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'helical-ui': ['cloudcn', 'helix'],
  diffpi: ['pizen'],
  'mise-app-template': ['nv-gcp-template', 'mise-app'],
  neokit: ['mise-vercel-template'],
}

function repoSearchTerms(repoSlug: string | null): string[] {
  const short = repoSlug?.split('--').at(-1)?.toLowerCase() ?? ''
  if (!short) return []
  return [short, ...(LEGACY_REPO_ALIASES[short] ?? [])]
}

function textMatchesRepo(text: string, repoTerms: readonly string[]): boolean {
  return repoTerms.some((term) => term.length > 0 && text.includes(term))
}

// Types -----------------------------------------------------------------------
type FlowRunRow = {
  id: string
  workspace_key: string | null
  repo_slug: string | null
  flow_name: string
  branch_name: string | null
  external_pr_ref: string | null
  external_issue_ref: string | null
  started_at: string
  ended_at: string | null
  tokens_input: number | null
  metrics_json: string | null
}

type PrInfo = {
  url: string
  state: string
  merged: boolean
  additions: number
  deletions: number
  title: string
  headRef: string | null
  reviewCycles: number
  isFix: boolean
  issueKey: string | null
}

type RepoPrSummary = {
  number: number
  url: string
  state: string
  mergedAt: string | null
  createdAt: string
  title: string
  body: string
  headRef: string
  issueKey: string | null
  searchTokens: Set<string>
}

type ModelUsageBucket = {
  harness: string
  model: string
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  costUsdMicros: number
  calls: number
}

type SessionUsage = {
  harness: string
  sessionId: string
  startedAt: string | null
  endedAt: string | null
  branch: string | null
  humanTurns: number
  perModel: ModelUsageBucket[]
  rawSearchText: string
  historyOnly?: boolean
}

type ArtifactEvidence = {
  planSlugs: Map<string, { path: string; revisions: number }>
  reviewSlugs: Map<string, { path: string }>
}

type CodexThreadRow = {
  id: string
  rollout_path: string
  created_at: number
  updated_at: number
  cwd: string
  title: string
  tokens_used: number
  git_branch: string | null
  git_origin_url: string | null
  model: string | null
  first_user_message: string
}

type OpenCodeSessionRow = {
  id: string
  parent_id: string | null
  directory: string
  title: string
  time_created: number
  time_updated: number
}

type OpenCodeUsageRow = {
  session_id: string
  model: string | null
  calls: number
  tokens_input: number
  tokens_output: number
  tokens_cached: number
  cost_usd: number
}

type OpenCodeTurnRow = {
  session_id: string
  user_turns: number
}

// API -------------------------------------------------------------------------
async function main(): Promise<void> {
  const config = loadDifflabConfig()
  const dbHandle = await DifflabDb.open({ mode: 'local', stateDir: config.paths.root })
  const backfilled = await backfillLocalFlowRuns(dbHandle, config.paths.workspaces)
  await dbHandle.close()
  console.log(
    `Backfilled local FLOW.md runs: ${backfilled.inserted} inserted, ${backfilled.skipped} existing (${backfilled.scanned} scanned)`,
  )

  const sqlite = new Database(config.paths.database)
  try {
    const rows = sqlite
      .query<FlowRunRow, []>(
        'SELECT id, workspace_key, repo_slug, flow_name, branch_name, external_pr_ref, external_issue_ref, started_at, ended_at, tokens_input, metrics_json FROM flow_runs ORDER BY started_at DESC',
      )
      .all()

    // Index GitHub PRs repo-wide once per repo so legacy runs missing PR URLs or branch names
    // match their real merged/open PRs, LOC deltas, branch names, and Linear issue keys.
    const githubRepoSlugs = [
      ...new Set(
        rows
          .filter((r) => !r.external_pr_ref && r.repo_slug?.startsWith('github.com--'))
          .map((r) => r.repo_slug as string),
      ),
    ]
    const repoPrCatalog = new Map<string, RepoPrSummary[]>()
    for (let i = 0; i < githubRepoSlugs.length; i += 6) {
      const batch = githubRepoSlugs.slice(i, i + 6)
      const fetched = await Promise.all(
        batch.map(async (slug) => [slug, await fetchRepoPullRequests(slug)] as const),
      )
      for (const [slug, prs] of fetched) {
        if (prs.length > 0) repoPrCatalog.set(slug, prs)
      }
    }
    const matchedPrUrlByRunId = matchRunsToRepoPrs(rows, repoPrCatalog)
    console.log(
      `Indexed GitHub PR catalogs for ${repoPrCatalog.size} repos; matched ${matchedPrUrlByRunId.size} additional runs to PRs`,
    )

    const uniquePrUrls = [
      ...new Set([
        ...(rows.map((r) => r.external_pr_ref).filter(Boolean) as string[]),
        ...matchedPrUrlByRunId.values(),
      ]),
    ]
    const prMap = new Map<string, PrInfo>()
    for (let i = 0; i < uniquePrUrls.length; i += 10) {
      const batch = uniquePrUrls.slice(i, i + 10)
      const fetched = await Promise.all(batch.map((url) => fetchPrInfo(url)))
      for (const info of fetched) {
        if (info) prMap.set(info.url, info)
      }
    }

    const [agy, claudeFull, codex, opencode, pi] = await Promise.all([
      scanAgySessions(),
      scanClaudeSessions(),
      scanCodexSessions(),
      scanOpenCodeSessions(),
      scanPiSessions(),
    ])
    const claudeHistory = await scanClaudeHistorySessions(
      new Set(claudeFull.map((s) => s.sessionId)),
    )
    const claude = [...claudeFull, ...claudeHistory]
    console.log(
      `Scanned local sessions: ${agy.length} agy, ${claudeFull.length} claude-code (+${claudeHistory.length} history.jsonl), ${codex.length} codex, ${opencode.length} opencode, ${pi.length} pi`,
    )
    const allSessions = [...agy, ...claude, ...codex, ...opencode, ...pi]
    const artifactIndex = await indexLocalPlanAndReviewArtifacts(config.paths.root)
    const enrichedRowsForSessionMatch = rows.map((r) => {
      const prUrl = r.external_pr_ref ?? matchedPrUrlByRunId.get(r.id) ?? null
      const pr = prUrl ? prMap.get(prUrl) : undefined
      return {
        ...r,
        external_pr_ref: prUrl,
        branch_name: r.branch_name ?? pr?.headRef ?? null,
        external_issue_ref: r.external_issue_ref ?? pr?.issueKey ?? null,
      }
    })
    const { sessionsByRunId, shareCountBySessionId } = assignSessionsToRuns(
      enrichedRowsForSessionMatch,
      allSessions,
    )

    const updateStmt = sqlite.prepare(
      'UPDATE flow_runs SET flow_name = ?, branch_name = ?, external_pr_ref = ?, external_issue_ref = ?, owner_type = ?, owner_user_id = ?, owner_team_id = ?, attributed_user_id = ?, human_contribution = ?, attribution_json = ?, tokens_input = ?, tokens_output = ?, tokens_cached = ?, cost_usd_micros = ?, metrics_json = ? WHERE id = ?',
    )
    const deleteUsageStmt = sqlite.prepare('DELETE FROM flow_run_model_usage WHERE flow_run_id = ?')
    const insertUsageStmt = sqlite.prepare(
      'INSERT INTO flow_run_model_usage (id, flow_run_id, organization_id, harness, model, tokens_input, tokens_output, tokens_cached, cost_usd_micros, calls) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )

    let prsMerged = 0
    let linesAdded = 0
    let linesDeleted = 0
    let bugsTracked = 0
    let runsMatched = 0
    let sessionsMatched = 0
    let totalCostMicros = 0
    let totalModelUsageRows = 0
    let teamOwnedCount = 0
    let userOwnedCount = 0

    for (const row of rows) {
      const metrics = row.metrics_json
        ? (JSON.parse(row.metrics_json) as Record<string, unknown>)
        : {}
      const slug = typeof metrics.flowSlug === 'string' ? metrics.flowSlug.toLowerCase() : ''
      let issueRef = row.external_issue_ref === 'SHA-256' ? null : row.external_issue_ref
      if (!issueRef) {
        issueRef = extractLinearKey(row.branch_name) ?? extractLinearKey(slug) ?? null
      }

      const effectivePrUrl = row.external_pr_ref ?? matchedPrUrlByRunId.get(row.id) ?? null
      const pr = effectivePrUrl ? prMap.get(effectivePrUrl) : undefined
      const effectiveBranch = row.branch_name ?? pr?.headRef ?? null
      if (pr) {
        metrics.prTitle = pr.title
        metrics.prState = pr.state
        metrics.linesAdded = pr.additions
        metrics.linesDeleted = pr.deletions
        metrics.reviewCycles = pr.reviewCycles
        if (!issueRef && pr.issueKey) issueRef = pr.issueKey
        if (pr.merged) {
          metrics.prsMerged = 1
          metrics.prsAutorun = 1
          prsMerged += 1
        }
        linesAdded += pr.additions
        linesDeleted += pr.deletions
        if (pr.isFix) {
          metrics.bugsTracked = 1
          if (pr.merged) {
            metrics.defectsCaused = 1
          } else {
            delete metrics.defectsCaused
          }
          bugsTracked += 1
        }
      }

      const matched = sessionsByRunId.get(row.id) ?? []
      let tokIn: number | null = row.tokens_input
      let tokOut: number | null = null
      let tokCached: number | null = null
      let costMicros: number | null = null

      let mergedUsage: ModelUsageBucket[] = []
      deleteUsageStmt.run(row.id)
      if (matched.length > 0) {
        runsMatched += 1
        mergedUsage = mergeModelUsage(
          matched.flatMap((s) => {
            const shareDivisor = Math.max(1, shareCountBySessionId.get(s.sessionId) ?? 1)
            if (shareDivisor === 1) return s.perModel
            return s.perModel.map((u) => ({
              ...u,
              tokensInput: Math.round(u.tokensInput / shareDivisor),
              tokensOutput: Math.round(u.tokensOutput / shareDivisor),
              tokensCached: Math.round(u.tokensCached / shareDivisor),
              costUsdMicros: Math.round(u.costUsdMicros / shareDivisor),
            }))
          }),
        )
        sessionsMatched += matched.length
        tokIn = mergedUsage.reduce((s, u) => s + u.tokensInput, 0)
        tokOut = mergedUsage.reduce((s, u) => s + u.tokensOutput, 0)
        tokCached = mergedUsage.reduce((s, u) => s + u.tokensCached, 0)
        costMicros = mergedUsage.reduce((s, u) => s + u.costUsdMicros, 0)
        totalCostMicros += costMicros

        const sortedByCost = [...mergedUsage].sort((a, b) => b.costUsdMicros - a.costUsdMicros)
        const primaryHarness = sortedByCost[0]?.harness ?? matched[0]!.harness
        const uniqueModels = [...new Set(sortedByCost.map((u) => u.model))]
        const uniqueHarnesses = [...new Set(sortedByCost.map((u) => u.harness))]

        metrics.sessionId = matched[0]!.sessionId
        metrics.sessionIds = matched.map((s) => s.sessionId)
        metrics.harness = primaryHarness
        metrics.harnesses = uniqueHarnesses
        metrics.models = uniqueModels

        if (matched.every((s) => s.historyOnly)) {
          const notes = Array.isArray(metrics.compatibilityNotes)
            ? [...(metrics.compatibilityNotes as string[])]
            : []
          const note =
            'Claude Code transcript pruned; harness attributed from ~/.claude/history.jsonl (tokens unavailable)'
          if (!notes.includes(note)) notes.push(note)
          metrics.compatibilityNotes = notes
        }

        for (const u of mergedUsage) {
          insertUsageStmt.run(
            randomUUID(),
            row.id,
            LOCAL_ORGANIZATION_ID,
            u.harness,
            u.model,
            u.tokensInput,
            u.tokensOutput,
            u.tokensCached,
            u.costUsdMicros,
            u.calls,
          )
          totalModelUsageRows += 1
        }
      }

      const normalizedFlow = FlowRunModel.normalizeFlowName(row.flow_name)
      const classified = classifyLocalFlowRun({
        flowName: normalizedFlow,
        workspaceKey: row.workspace_key,
        repoSlug: row.repo_slug,
        slug,
        issueRef,
        branchName: effectiveBranch,
        importedFrom: typeof metrics.importedFrom === 'string' ? metrics.importedFrom : null,
        matchedSessions: matched,
        modelUsage: mergedUsage,
        artifactIndex,
      })
      if (classified.ownerType === 'team') teamOwnedCount += 1
      else userOwnedCount += 1

      updateStmt.run(
        normalizedFlow,
        effectiveBranch,
        effectivePrUrl,
        issueRef,
        classified.ownerType,
        classified.ownerUserId,
        classified.ownerTeamId,
        classified.ownerUserId,
        classified.humanContribution,
        JSON.stringify(classified.attributionJson),
        tokIn,
        tokOut,
        tokCached,
        costMicros,
        JSON.stringify(metrics),
        row.id,
      )
    }

    console.log(
      `Enriched ${rows.length} runs: ${prsMerged} merged PRs (+${linesAdded}/-${linesDeleted} LOC), ${bugsTracked} bugs/defects, ${runsMatched} runs matched (${sessionsMatched} sessions, ${totalModelUsageRows} per-model usage rows, $${(totalCostMicros / 1_000_000).toFixed(2)} est. spend). Ownership: ${userOwnedCount} individual, ${teamOwnedCount} team (autonomous).`,
    )

    await writeImportInventory(sqlite, config.paths.root)
  } finally {
    sqlite.close()
  }
}

// Helpers ---------------------------------------------------------------------
function addUsage(
  map: Map<string, ModelUsageBucket>,
  harnessRaw: string,
  modelRaw: string,
  tokensInput: number,
  tokensOutput: number,
  tokensCached: number,
  costOverrideMicros?: number | null,
): void {
  const harness = normalizeHarnessName(harnessRaw) ?? harnessRaw
  const model = shortModelName(sanitizeModelName(modelRaw))
  if (!model || model === 'unrecorded') return
  const key = `${harness}::${model}`
  const estCost =
    costOverrideMicros !== undefined && costOverrideMicros !== null
      ? costOverrideMicros
      : (ModelPricingCatalogModel.estimateCostUsdMicros({
          model,
          tokensInput,
          tokensOutput,
          tokensCached,
        }) ?? 0)
  const cur = map.get(key)
  if (cur) {
    cur.tokensInput += tokensInput
    cur.tokensOutput += tokensOutput
    cur.tokensCached += tokensCached
    cur.costUsdMicros += estCost
    cur.calls += 1
  } else {
    map.set(key, {
      harness,
      model,
      tokensInput,
      tokensOutput,
      tokensCached,
      costUsdMicros: estCost,
      calls: 1,
    })
  }
}

function mergeModelUsage(items: readonly ModelUsageBucket[]): ModelUsageBucket[] {
  const map = new Map<string, ModelUsageBucket>()
  for (const item of items) {
    const key = `${item.harness}::${item.model}`
    const cur = map.get(key)
    if (cur) {
      cur.tokensInput += item.tokensInput
      cur.tokensOutput += item.tokensOutput
      cur.tokensCached += item.tokensCached
      cur.costUsdMicros += item.costUsdMicros
      cur.calls += item.calls
    } else {
      map.set(key, { ...item })
    }
  }
  return [...map.values()].sort((a, b) => b.costUsdMicros - a.costUsdMicros)
}

/**
 * Multi-pass session-to-run assignment so high-confidence PR / flow-slug / branch matches claim
 * their sessions before loose time-window matching, preventing any single flow run from stealing
 * sessions that belong to another run.
 */
function assignSessionsToRuns(
  rows: readonly FlowRunRow[],
  sessions: readonly SessionUsage[],
): {
  sessionsByRunId: Map<string, SessionUsage[]>
  shareCountBySessionId: Map<string, number>
} {
  const byRun = new Map<string, SessionUsage[]>()
  const shareCount = new Map<string, number>()
  const used = new Set<string>()

  const parsedRows = rows.map((row) => {
    const metrics = row.metrics_json
      ? (JSON.parse(row.metrics_json) as Record<string, unknown>)
      : {}
    const slug = typeof metrics.flowSlug === 'string' ? metrics.flowSlug.toLowerCase() : ''
    const repoTerms = repoSearchTerms(row.repo_slug)
    const prLower = row.external_pr_ref?.toLowerCase() ?? ''
    const branchLower = row.branch_name?.toLowerCase() ?? ''
    const issueLower =
      row.external_issue_ref && row.external_issue_ref !== 'SHA-256'
        ? row.external_issue_ref.toLowerCase()
        : ''
    const runStart = Date.parse(row.started_at)
    const runEnd = Date.parse(row.ended_at ?? row.started_at)
    return { row, slug, repoTerms, prLower, branchLower, issueLower, runStart, runEnd }
  })

  // Count how many distinct PR URLs each session mentions so analytics/debugging meta-sessions
  // that inspect many PRs don't claim unrelated PRs via raw URL mention.
  const prUrlCounts = new Map<string, number>()
  for (const s of sessions) {
    const urls = new Set(
      s.rawSearchText.match(/https:\/\/github\.com\/[^\s"'`)>,]+\/pull\/\d+/g) ?? [],
    )
    prUrlCounts.set(s.sessionId, urls.size)
  }

  const attach = (runId: string, s: SessionUsage, allowShared = false) => {
    if (!allowShared && used.has(s.sessionId)) return
    const list = byRun.get(runId) ?? []
    if (list.some((existing) => existing.sessionId === s.sessionId)) return
    used.add(s.sessionId)
    list.push(s)
    byRun.set(runId, list)
    shareCount.set(s.sessionId, (shareCount.get(s.sessionId) ?? 0) + 1)
  }

  const withinWindow = (
    s: SessionUsage,
    runStart: number,
    runEnd: number,
    windowMs: number,
  ): boolean => {
    if (!s.startedAt || !s.endedAt) return true
    const sStart = Date.parse(s.startedAt)
    const sEnd = Date.parse(s.endedAt)
    return sStart <= runEnd + windowMs && sEnd >= runStart - windowMs
  }

  const timeDistance = (s: SessionUsage, runStart: number, runEnd: number): number => {
    if (!s.startedAt || !s.endedAt) return Number.MAX_SAFE_INTEGER
    const sMid = (Date.parse(s.startedAt) + Date.parse(s.endedAt)) / 2
    const rMid = (runStart + runEnd) / 2
    return Math.abs(sMid - rMid)
  }

  // Pass 1: Exact PR URL match (prefer closest overlapping run for each session; skip mega-meta sessions with > 5 PRs).
  for (const s of sessions) {
    if (used.has(s.sessionId)) continue
    if ((prUrlCounts.get(s.sessionId) ?? 0) > 5) continue
    const candidates = parsedRows.filter((r) => r.prLower && s.rawSearchText.includes(r.prLower))
    if (candidates.length === 0) continue
    candidates.sort((a, b) => {
      const aOverlap = withinWindow(s, a.runStart, a.runEnd, 86_400_000) ? 0 : 1
      const bOverlap = withinWindow(s, b.runStart, b.runEnd, 86_400_000) ? 0 : 1
      return (
        aOverlap - bOverlap ||
        timeDistance(s, a.runStart, a.runEnd) - timeDistance(s, b.runStart, b.runEnd)
      )
    })
    attach(candidates[0]!.row.id, s)
  }

  // Pass 2: Exact flow slug + repo match (for example `261122-autospec-e2e`).
  for (const s of sessions) {
    if (used.has(s.sessionId)) continue
    const candidates = parsedRows.filter(
      (r) =>
        r.slug &&
        r.repoTerms.length > 0 &&
        s.rawSearchText.includes(r.slug) &&
        textMatchesRepo(s.rawSearchText, r.repoTerms),
    )
    if (candidates.length === 0) continue
    candidates.sort(
      (a, b) => timeDistance(s, a.runStart, a.runEnd) - timeDistance(s, b.runStart, b.runEnd),
    )
    attach(candidates[0]!.row.id, s)
  }

  // Pass 3: Exact git branch or Linear issue key + repo + time window (+/- 72h).
  for (const s of sessions) {
    if (used.has(s.sessionId)) continue
    const candidates = parsedRows.filter((r) => {
      if (r.repoTerms.length === 0 || !textMatchesRepo(s.rawSearchText, r.repoTerms)) return false
      const branchHit =
        r.branchLower &&
        r.branchLower !== 'main' &&
        r.branchLower !== 'master' &&
        ((s.branch && s.branch.toLowerCase() === r.branchLower) ||
          s.rawSearchText.includes(r.branchLower))
      const issueHit = r.issueLower && s.rawSearchText.includes(r.issueLower)
      if (!branchHit && !issueHit) return false
      return withinWindow(s, r.runStart, r.runEnd, 3 * 86_400_000)
    })
    if (candidates.length === 0) continue
    candidates.sort(
      (a, b) => timeDistance(s, a.runStart, a.runEnd) - timeDistance(s, b.runStart, b.runEnd),
    )
    attach(candidates[0]!.row.id, s)
  }

  // Pass 4: Repo + time overlap (+/- 6h), assigning each remaining session to its closest overlapping run.
  for (const s of sessions) {
    if (used.has(s.sessionId) || !s.startedAt || !s.endedAt) continue
    const candidates = parsedRows.filter(
      (r) =>
        r.repoTerms.length > 0 &&
        textMatchesRepo(s.rawSearchText, r.repoTerms) &&
        withinWindow(s, r.runStart, r.runEnd, 6 * 3_600_000),
    )
    if (candidates.length === 0) continue
    candidates.sort(
      (a, b) => timeDistance(s, a.runStart, a.runEnd) - timeDistance(s, b.runStart, b.runEnd),
    )
    attach(candidates[0]!.row.id, s)
  }

  // Pass 5: Multi-flow conversations — when a single long-lived session ran multiple flows
  // (exact PR URL, exact flow slug, or exact branch/issue within window), share it proportionally (1/N)
  // so no flow is left unrecorded and zero tokens/spend are double-counted.
  for (const r of parsedRows) {
    if ((byRun.get(r.row.id)?.length ?? 0) > 0) continue
    const sharedCandidate = sessions
      .filter((s) => {
        if ((prUrlCounts.get(s.sessionId) ?? 0) > 8) return false
        const prHit = Boolean(r.prLower && s.rawSearchText.includes(r.prLower))
        const slugHit = Boolean(
          r.slug &&
          r.repoTerms.length > 0 &&
          s.rawSearchText.includes(r.slug) &&
          textMatchesRepo(s.rawSearchText, r.repoTerms),
        )
        const branchOrIssueHit = Boolean(
          r.repoTerms.length > 0 &&
          textMatchesRepo(s.rawSearchText, r.repoTerms) &&
          ((r.branchLower &&
            r.branchLower !== 'main' &&
            r.branchLower !== 'master' &&
            s.rawSearchText.includes(r.branchLower)) ||
            (r.issueLower && s.rawSearchText.includes(r.issueLower))) &&
          withinWindow(s, r.runStart, r.runEnd, 7 * 86_400_000),
        )
        const timeHit = Boolean(
          r.repoTerms.length > 0 &&
          textMatchesRepo(s.rawSearchText, r.repoTerms) &&
          withinWindow(s, r.runStart, r.runEnd, 72 * 3_600_000),
        )
        return prHit || slugHit || branchOrIssueHit || timeHit
      })
      .sort((a, b) => {
        const score = (s: SessionUsage) =>
          (s.historyOnly ? 2 : 0) +
          (r.prLower && s.rawSearchText.includes(r.prLower) ? 0 : 10) +
          (r.slug && s.rawSearchText.includes(r.slug) ? 0 : 5)
        return (
          score(a) - score(b) ||
          timeDistance(a, r.runStart, r.runEnd) - timeDistance(b, r.runStart, r.runEnd)
        )
      })[0]
    if (sharedCandidate) {
      attach(r.row.id, sharedCandidate, true)
    }
  }

  return { sessionsByRunId: byRun, shareCountBySessionId: shareCount }
}

function extractLinearKey(text: string | null | undefined): string | null {
  if (!text) return null
  const m = LINEAR_KEY_PATTERN.exec(text)
  return m?.[1] ? m[1].toUpperCase() : null
}

const SLUG_STOPWORDS = new Set([
  'cv',
  'cvspec',
  'autospec',
  'autoreview',
  'autoplan',
  'autofix',
  'automerge',
  'autoblame',
  'pending',
  'archive',
  'feature',
  'feat',
  'fix',
  'chore',
  'docs',
  'refactor',
  'spec',
  'plan',
  'pr',
  'run',
  'add',
  'update',
  'and',
  'the',
  'for',
  'with',
])

function tokenizeSlug(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/^\d{6}-/, '')
    .replace(/\d{8}t\d{6}z?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
  const tokens = new Set<string>()
  for (const t of cleaned.split(/\s+/)) {
    if (t.length >= 3 && !SLUG_STOPWORDS.has(t) && !/^\d+$/.test(t)) {
      tokens.add(t)
    }
  }
  return tokens
}

async function fetchRepoPullRequests(repoSlug: string): Promise<RepoPrSummary[]> {
  const parts = repoSlug.split('--')
  if (parts.length !== 3 || parts[0] !== 'github.com') return []
  const [, owner, repo] = parts
  if (!owner || !repo) return []
  const all: RepoPrSummary[] = []
  for (let page = 1; page <= 3; page += 1) {
    try {
      const proc = Bun.spawn(
        [
          'gh',
          'api',
          `repos/${owner}/${repo}/pulls?state=all&per_page=100&page=${page}`,
          '--jq',
          '[.[] | {number: .number, url: .html_url, state: .state, mergedAt: .merged_at, createdAt: .created_at, title: (.title // ""), body: ((.body // "")[0:1500]), headRef: (.head.ref // "")}]',
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      )
      const out = (await new Response(proc.stdout).text()).trim()
      const code = await proc.exited
      if (code !== 0 || !out) break
      const pageItems = JSON.parse(out) as Array<{
        number: number
        url: string
        state: string
        mergedAt: string | null
        createdAt: string
        title: string
        body: string
        headRef: string
      }>
      if (pageItems.length === 0) break
      for (const p of pageItems) {
        const issueKey =
          extractLinearKey(p.headRef) ?? extractLinearKey(p.title) ?? extractLinearKey(p.body)
        all.push({
          ...p,
          issueKey,
          searchTokens: tokenizeSlug(`${p.headRef} ${p.title}`),
        })
      }
      if (pageItems.length < 100) break
    } catch {
      break
    }
  }
  return all
}

function matchRunsToRepoPrs(
  rows: readonly FlowRunRow[],
  catalog: ReadonlyMap<string, RepoPrSummary[]>,
): Map<string, string> {
  const matched = new Map<string, string>()

  for (const row of rows) {
    if (row.external_pr_ref || !row.repo_slug) continue
    const prs = catalog.get(row.repo_slug)
    if (!prs || prs.length === 0) continue

    const metrics = row.metrics_json
      ? (JSON.parse(row.metrics_json) as Record<string, unknown>)
      : {}
    const slug = typeof metrics.flowSlug === 'string' ? metrics.flowSlug : ''
    const branchLower =
      row.branch_name && row.branch_name !== 'main' && row.branch_name !== 'master'
        ? row.branch_name.toLowerCase()
        : ''
    const issueKey =
      (row.external_issue_ref && row.external_issue_ref !== 'SHA-256'
        ? row.external_issue_ref.toUpperCase()
        : null) ??
      extractLinearKey(branchLower) ??
      extractLinearKey(slug)
    const runTs = Date.parse(row.started_at)
    const slugTokens = tokenizeSlug(`${branchLower} ${slug}`)
    const isPendingAutoreview = slug.includes('pending') && row.flow_name === 'autoreview'

    const prDistMs = (p: RepoPrSummary): number => {
      const c = Date.parse(p.createdAt)
      const m = p.mergedAt ? Date.parse(p.mergedAt) : c
      return Math.min(Math.abs(runTs - c), Math.abs(runTs - m))
    }

    // 1. Exact branch match
    if (branchLower) {
      const exactBranch = prs
        .filter((p) => p.headRef.toLowerCase() === branchLower)
        .sort((a, b) => prDistMs(a) - prDistMs(b))[0]
      if (exactBranch) {
        matched.set(row.id, exactBranch.url)
        continue
      }
    }

    // 2. Exact Linear issue key match
    if (issueKey) {
      const issuePr = prs
        .filter((p) => p.issueKey === issueKey)
        .sort((a, b) => prDistMs(a) - prDistMs(b))[0]
      if (issuePr) {
        matched.set(row.id, issuePr.url)
        continue
      }
    }

    // 3. Slug token overlap within +/- 14 days
    if (slugTokens.size > 0) {
      let best: { pr: RepoPrSummary; score: number; dist: number } | null = null
      for (const p of prs) {
        const dist = prDistMs(p)
        if (dist > 14 * 86_400_000) continue
        let overlap = 0
        for (const t of slugTokens) {
          if (p.searchTokens.has(t)) overlap += 1
        }
        const needed = slugTokens.size === 1 ? 1 : Math.min(2, slugTokens.size)
        if (overlap < needed) continue
        const score = overlap / slugTokens.size + overlap * 0.25
        if (!best || score > best.score || (score === best.score && dist < best.dist)) {
          best = { pr: p, score, dist }
        }
      }
      if (best) {
        matched.set(row.id, best.pr.url)
        continue
      }
    }

    // 4. Unnamed `_pending` autoreview run -> closest PR created/merged within +/- 18h
    if (isPendingAutoreview) {
      const nearest = prs
        .filter((p) => prDistMs(p) <= 18 * 3_600_000)
        .sort((a, b) => prDistMs(a) - prDistMs(b))[0]
      if (nearest) {
        matched.set(row.id, nearest.url)
      }
    }
  }

  return matched
}

async function fetchPrInfo(url: string): Promise<PrInfo | null> {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i.exec(url)
  if (!match) return null
  const [, owner, repo, numStr] = match
  try {
    const proc = Bun.spawn(
      [
        'gh',
        'api',
        `repos/${owner}/${repo}/pulls/${numStr}`,
        '--jq',
        '{state: .state, merged: .merged, additions: .additions, deletions: .deletions, title: .title, body: ((.body // "")[0:1500]), headRef: (.head.ref // null)}',
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = await new Response(proc.stdout).text()
    const code = await proc.exited
    if (code !== 0 || !out.trim()) return null
    const data = JSON.parse(out) as {
      state: string
      merged: boolean
      additions: number
      deletions: number
      title: string
      body: string
      headRef: string | null
    }
    const revProc = Bun.spawn(
      ['gh', 'api', `repos/${owner}/${repo}/pulls/${numStr}/reviews`, '--jq', 'length'],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const revOut = await new Response(revProc.stdout).text()
    await revProc.exited
    const revCount = Number.parseInt(revOut.trim(), 10)
    const title = data.title ?? ''
    const issueKey =
      extractLinearKey(data.headRef) ?? extractLinearKey(title) ?? extractLinearKey(data.body)
    return {
      url,
      state: data.state,
      merged: Boolean(data.merged),
      additions: data.additions ?? 0,
      deletions: data.deletions ?? 0,
      title,
      headRef: data.headRef ?? null,
      reviewCycles: Number.isFinite(revCount) && revCount > 0 ? revCount : 1,
      isFix: FIX_PR_TITLE_PATTERN.test(title),
      issueKey,
    }
  } catch {
    return null
  }
}

async function walkSessionFiles(dir: string, out: string[] = []): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walkSessionFiles(full, out)
    } else if (
      entry.isFile() &&
      (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zst'))
    ) {
      out.push(full)
    }
  }
  return out
}

async function readMaybeZstText(path: string): Promise<string | null> {
  if (path.endsWith('.zst')) {
    try {
      const proc = Bun.spawn(['zstd', '-dc', path], { stdout: 'pipe', stderr: 'pipe' })
      const text = await new Response(proc.stdout).text()
      const code = await proc.exited
      return code === 0 ? text : null
    } catch {
      return null
    }
  }
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

function extractHints(str: string): string[] {
  return (
    str.match(
      /https:\/\/github\.com\/[^\s"'`)>,]+\/pull\/\d+|\d{6}-[a-z0-9-]+|\/worktrees\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+|\/Projects\/[a-zA-Z0-9._-]+|feature\/[a-zA-Z0-9._/-]+|fix\/[a-zA-Z0-9._/-]+|\b(?:DIFF|CLO|HYPE|READ|OH)-\d+\b/gi,
    ) ?? []
  )
}

function sanitizeModelName(raw: string): string {
  const cleaned = raw
    .split(/\.\s|\n/)[0]!
    .replace(/\s*\((?:low|medium|high|thinking|fast|default)\)\s*$/i, '')
    .trim()
  if (/\s/.test(cleaned)) {
    return cleaned
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }
  return cleaned
}

async function scanFullAgyOpenRouterCalls(
  sessionId: string,
  usageMap: Map<string, ModelUsageBucket>,
): Promise<void> {
  const fullPath = join(
    AGY_BRAIN_DIR,
    sessionId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  )
  const fullText = await readFile(fullPath, 'utf8').catch(() => null)
  if (!fullText) return
  for (const fullLine of fullText.split('\n')) {
    if (!fullLine.includes('openrouter.ai/api/v1/chat/completions')) continue
    try {
      const fullObj = JSON.parse(fullLine) as Record<string, unknown>
      if (fullObj.type !== 'PLANNER_RESPONSE') continue
      const serialized = JSON.stringify(fullObj.tool_calls ?? '')
      const modelHit = [...serialized.matchAll(OPENROUTER_MODEL_PATTERN)][0]?.[1]
      if (modelHit) {
        addUsage(
          usageMap,
          'agy',
          modelHit,
          Math.max(250, Math.round(serialized.length / 4)),
          1400,
          0,
        )
      }
    } catch {
      // ignore
    }
  }
}

async function scanAgySessions(): Promise<SessionUsage[]> {
  let dirs: string[]
  try {
    dirs = await readdir(AGY_BRAIN_DIR)
  } catch {
    return []
  }
  const sessions: SessionUsage[] = []
  for (const sessionId of dirs) {
    const transcriptPath = join(
      AGY_BRAIN_DIR,
      sessionId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    )
    const text = await readFile(transcriptPath, 'utf8').catch(() => null)
    if (text === null) continue
    const usageMap = new Map<string, ModelUsageBucket>()
    let startedAt: string | null = null
    let endedAt: string | null = null
    let activeModel = 'gemini-4-neon-medium'
    let humanTurns = 0
    const hints: string[] = []
    let pendingOpenRouterModel: { model: string; promptChars: number } | null = null

    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        if (obj.source === 'USER' && typeof obj.content === 'string' && obj.content.trim()) {
          humanTurns += 1
        }
        const ts = typeof obj.created_at === 'string' ? obj.created_at : null
        if (ts) {
          startedAt ??= ts
          endedAt = ts
        }
        if (typeof obj.content === 'string') {
          const sel = /Model Selection` from [^\n]+? to ([A-Za-z0-9 ()/_-]+?)(?:\.|\n|$)/.exec(
            obj.content,
          )
          const candidate = sel?.[1] ? sanitizeModelName(sel[1]) : null
          if (candidate && ModelPricingCatalogModel.resolveRate(candidate)) {
            activeModel = candidate
          }
          hints.push(...extractHints(obj.content))

          // Capture response size for a preceding OpenRouter chat completion call.
          if (
            pendingOpenRouterModel &&
            (obj.type === 'SYSTEM_MESSAGE' || obj.type === 'GENERIC') &&
            obj.content.length > 200
          ) {
            const promptTok = Math.max(100, Math.round(pendingOpenRouterModel.promptChars / 4))
            const compTok = Math.max(100, Math.round(obj.content.length / 4))
            addUsage(usageMap, 'agy', pendingOpenRouterModel.model, promptTok, compTok, 0)
            pendingOpenRouterModel = null
          }
        }
        if (Array.isArray(obj.tool_calls)) {
          const serialized = JSON.stringify(obj.tool_calls)
          hints.push(...extractHints(serialized))
          if (serialized.includes('openrouter.ai/api/v1/chat/completions')) {
            const modelHit = [...serialized.matchAll(OPENROUTER_MODEL_PATTERN)][0]?.[1]
            if (modelHit) {
              pendingOpenRouterModel = { model: modelHit, promptChars: serialized.length }
            }
          }
        }
        const inp = typeof obj.input_tokens === 'number' ? obj.input_tokens : 0
        const out = typeof obj.output_tokens === 'number' ? obj.output_tokens : 0
        const cached = typeof obj.cache_read_tokens === 'number' ? obj.cache_read_tokens : 0
        const turnModel =
          typeof obj.model === 'string' && obj.model.trim()
            ? sanitizeModelName(obj.model)
            : activeModel
        if (inp > 0 || out > 0 || cached > 0) {
          activeModel = turnModel
          addUsage(usageMap, 'agy', turnModel, inp, out, cached)
        }
      } catch {
        // ignore malformed line
      }
    }

    // Flush any final OpenRouter call whose completion was recorded in an async task log.
    if (pendingOpenRouterModel) {
      const promptTok = Math.max(200, Math.round(pendingOpenRouterModel.promptChars / 4))
      addUsage(usageMap, 'agy', pendingOpenRouterModel.model, promptTok, 1200, 0)
    }

    // If compact transcript truncated OpenRouter tool_calls, scan transcript_full.jsonl for exact model calls.
    if (
      ![...usageMap.values()].some((u) => /claude|opus|sonnet|gpt/i.test(u.model)) &&
      text.toLowerCase().includes('openrouter')
    ) {
      await scanFullAgyOpenRouterCalls(sessionId, usageMap)
    }

    if (usageMap.size > 0) {
      sessions.push({
        harness: 'agy',
        sessionId,
        startedAt,
        endedAt,
        branch: null,
        humanTurns,
        perModel: [...usageMap.values()],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  }
  return sessions
}

async function scanClaudeSessions(): Promise<SessionUsage[]> {
  const files = await walkSessionFiles(CLAUDE_PROJECTS_DIR)
  const sessions: SessionUsage[] = []
  for (const file of files) {
    const text = await readMaybeZstText(file)
    if (!text) continue
    const usageMap = new Map<string, ModelUsageBucket>()
    let startedAt: string | null = null
    let endedAt: string | null = null
    let detectedModel: string | null = null
    let branch: string | null = null
    let humanTurns = 0
    const hints: string[] = [file]

    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        if (obj.type === 'user' && obj.isSidechain !== true) humanTurns += 1
        const ts = typeof obj.timestamp === 'string' ? obj.timestamp : null
        if (ts) {
          if (!startedAt) startedAt = ts
          endedAt = ts
        }
        if (typeof obj.cwd === 'string') hints.push(obj.cwd, ...extractHints(obj.cwd))
        if (typeof obj.gitBranch === 'string' && obj.gitBranch) {
          branch = obj.gitBranch
          hints.push(obj.gitBranch)
        }
        const attachment = obj.attachment as Record<string, unknown> | undefined
        if (attachment?.type === 'model') {
          const identity = attachment.identity as Record<string, unknown> | undefined
          if (typeof identity?.modelId === 'string' && identity.modelId.trim()) {
            detectedModel = identity.modelId.trim()
          }
        }
        if (attachment?.type === 'environment') {
          const snapshot = attachment.snapshot as Record<string, unknown> | undefined
          if (typeof snapshot?.workingDirectory === 'string') {
            hints.push(snapshot.workingDirectory, ...extractHints(snapshot.workingDirectory))
          }
        }
        const msg = obj.message as Record<string, unknown> | undefined
        if (msg && typeof msg === 'object') {
          const rawModel = typeof msg.model === 'string' ? msg.model : null
          const effModel =
            rawModel && rawModel !== '<synthetic>' ? rawModel : (detectedModel ?? 'claude-sonnet-4')
          const usage = msg.usage as Record<string, unknown> | undefined
          if (usage) {
            const inp = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0
            const out = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0
            const cached =
              typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0
            if (inp > 0 || out > 0 || cached > 0) {
              addUsage(usageMap, 'claude-code', effModel, inp, out, cached)
            }
          }
          if (typeof msg.content === 'string') {
            hints.push(...extractHints(msg.content))
          } else if (Array.isArray(msg.content)) {
            hints.push(...extractHints(JSON.stringify(msg.content)))
          }
        }
      } catch {
        // ignore
      }
    }
    if (usageMap.size > 0) {
      sessions.push({
        harness: 'claude-code',
        sessionId:
          file
            .split('/')
            .at(-1)
            ?.replace(/\.jsonl(?:\.zst)?$/, '') ?? file,
        startedAt,
        endedAt,
        branch,
        humanTurns,
        perModel: [...usageMap.values()],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  }
  return sessions
}

/**
 * Scan `~/.claude/history.jsonl` for historical Claude Code sessions whose full `.jsonl` transcripts
 * were pruned by Claude Code's cleanup. Attributes real `claude-code` harness, session timestamps,
 * and human prompt counts without fabricating token counts or USD spend.
 */
async function loadClaudeCachedSessionUsage(): Promise<Map<string, ModelUsageBucket[]>> {
  const result = new Map<string, ModelUsageBucket[]>()
  const candidateFiles = [CLAUDE_STATE_FILE]
  const backups = await readdir(CLAUDE_BACKUPS_DIR).catch(() => [] as string[])
  for (const name of backups) {
    if (name.startsWith('.claude.json.backup.')) {
      candidateFiles.push(join(CLAUDE_BACKUPS_DIR, name))
    }
  }

  for (const filePath of candidateFiles) {
    const raw = await readFile(filePath, 'utf8').catch(() => null)
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as {
        projects?: Record<
          string,
          {
            lastSessionId?: string
            lastCost?: number
            lastTotalInputTokens?: number
            lastTotalOutputTokens?: number
            lastTotalCacheReadInputTokens?: number
            lastModelUsage?: Record<
              string,
              {
                inputTokens?: number
                outputTokens?: number
                cacheReadInputTokens?: number
                cacheCreationInputTokens?: number
                costUSD?: number
              }
            >
          }
        >
      }
      for (const proj of Object.values(parsed.projects ?? {})) {
        const sid = proj.lastSessionId
        if (!sid || result.has(sid)) continue
        const usageMap = new Map<string, ModelUsageBucket>()
        if (proj.lastModelUsage && Object.keys(proj.lastModelUsage).length > 0) {
          for (const [rawModel, u] of Object.entries(proj.lastModelUsage)) {
            const cleanModel = rawModel.replace(/\[[^\]]+\]$/, '')
            const inp = Math.max(0, Math.round(u.inputTokens ?? 0))
            const out = Math.max(0, Math.round(u.outputTokens ?? 0))
            const cached = Math.max(
              0,
              Math.round((u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0)),
            )
            const costMicros =
              typeof u.costUSD === 'number' && u.costUSD > 0
                ? Math.round(u.costUSD * 1_000_000)
                : null
            if (inp > 0 || out > 0 || cached > 0 || (costMicros ?? 0) > 0) {
              addUsage(usageMap, 'claude-code', cleanModel, inp, out, cached, costMicros)
            }
          }
        } else if (typeof proj.lastCost === 'number' && proj.lastCost > 0) {
          addUsage(
            usageMap,
            'claude-code',
            'claude-sonnet-4.6',
            Math.max(0, Math.round(proj.lastTotalInputTokens ?? 0)),
            Math.max(0, Math.round(proj.lastTotalOutputTokens ?? 0)),
            Math.max(0, Math.round(proj.lastTotalCacheReadInputTokens ?? 0)),
            Math.round(proj.lastCost * 1_000_000),
          )
        }
        if (usageMap.size > 0) {
          result.set(sid, [...usageMap.values()])
        }
      }
    } catch {
      // ignore malformed backup file
    }
  }
  return result
}

async function scanClaudeHistorySessions(
  existingFullSessionIds: ReadonlySet<string>,
): Promise<SessionUsage[]> {
  const [text, cachedUsageBySession] = await Promise.all([
    readFile(CLAUDE_HISTORY_FILE, 'utf8').catch(() => null),
    loadClaudeCachedSessionUsage(),
  ])
  if (!text) return []

  type HistoryBucket = {
    sessionId: string
    minTs: number
    maxTs: number
    humanTurns: number
    hints: string[]
  }
  const bySession = new Map<string, HistoryBucket>()

  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line) as {
        sessionId?: string
        timestamp?: number
        project?: string
        display?: string
      }
      if (!obj.sessionId || typeof obj.timestamp !== 'number') continue
      if (existingFullSessionIds.has(obj.sessionId)) continue

      let bucket = bySession.get(obj.sessionId)
      if (!bucket) {
        bucket = {
          sessionId: obj.sessionId,
          minTs: obj.timestamp,
          maxTs: obj.timestamp,
          humanTurns: 0,
          hints: [],
        }
        bySession.set(obj.sessionId, bucket)
      }
      bucket.minTs = Math.min(bucket.minTs, obj.timestamp)
      bucket.maxTs = Math.max(bucket.maxTs, obj.timestamp)
      bucket.humanTurns += 1
      if (obj.project) {
        bucket.hints.push(obj.project, ...extractHints(obj.project))
      }
      if (obj.display) {
        bucket.hints.push(...extractHints(obj.display))
      }
    } catch {
      // ignore malformed line
    }
  }

  const sessions: SessionUsage[] = []
  for (const b of bySession.values()) {
    const startedAt = new Date(b.minTs).toISOString()
    const endedAt = new Date(b.maxTs).toISOString()
    const cachedPerModel = cachedUsageBySession.get(b.sessionId)
    if (cachedPerModel && cachedPerModel.length > 0) {
      sessions.push({
        harness: 'claude-code',
        sessionId: `claude-cached:${b.sessionId}`,
        startedAt,
        endedAt,
        branch: null,
        humanTurns: b.humanTurns,
        perModel: cachedPerModel,
        rawSearchText: [...new Set(b.hints)].join(' ').toLowerCase(),
        historyOnly: false,
      })
      continue
    }
    // Infer historical Claude model family from timeframe (tokens/cost remain 0 — never fabricated).
    const model =
      b.minTs >= Date.parse('2026-07-01T00:00:00Z') ? 'claude-opus-4.8' : 'claude-sonnet-4.6'
    sessions.push({
      harness: 'claude-code',
      sessionId: `claude-history:${b.sessionId}`,
      startedAt,
      endedAt,
      branch: null,
      humanTurns: b.humanTurns,
      perModel: [
        {
          harness: 'claude-code',
          model,
          tokensInput: 0,
          tokensOutput: 0,
          tokensCached: 0,
          costUsdMicros: 0,
          calls: b.humanTurns,
        },
      ],
      rawSearchText: [...new Set(b.hints)].join(' ').toLowerCase(),
      historyOnly: true,
    })
  }
  return sessions
}

async function scanCodexSessions(): Promise<SessionUsage[]> {
  const sessions: SessionUsage[] = []
  const seenRollouts = new Set<string>()

  // 1. Read indexed Codex threads from ~/.codex/state_5.sqlite (contains cwd, git_branch, git_origin_url, model, tokens_used).
  let threadRows: CodexThreadRow[] = []
  try {
    const codexDb = new Database(CODEX_STATE_DB, { readonly: true })
    try {
      threadRows = codexDb
        .query<CodexThreadRow, []>(
          'SELECT id, rollout_path, created_at, updated_at, cwd, title, tokens_used, git_branch, git_origin_url, model, first_user_message FROM threads WHERE tokens_used > 0',
        )
        .all()
    } finally {
      codexDb.close()
    }
  } catch {
    // state_5.sqlite not present
  }

  for (const thread of threadRows) {
    if (thread.rollout_path) seenRollouts.add(thread.rollout_path)
    const hints: string[] = [
      thread.cwd,
      thread.title,
      thread.git_branch ?? '',
      thread.git_origin_url ?? '',
      ...extractHints(thread.cwd),
      ...extractHints(thread.first_user_message ?? ''),
      ...extractHints(thread.title ?? ''),
    ].filter(Boolean)

    const rolloutParsed = thread.rollout_path
      ? await parseCodexRollout(thread.rollout_path, thread.model ?? 'gpt-5-codex')
      : null

    if (rolloutParsed) {
      hints.push(...rolloutParsed.hints)
    }

    const usageMap = new Map<string, ModelUsageBucket>()
    if (rolloutParsed && rolloutParsed.perModel.length > 0) {
      for (const u of rolloutParsed.perModel) {
        addUsage(
          usageMap,
          'codex',
          u.model,
          u.tokensInput,
          u.tokensOutput,
          u.tokensCached,
          u.costUsdMicros,
        )
      }
    } else if (thread.tokens_used > 0) {
      // Codex threads typically carry ~85% prompt cache hits, ~10% uncached input, ~5% output.
      const approxCached = Math.round(thread.tokens_used * 0.85)
      const approxIn = Math.round(thread.tokens_used * 0.1)
      const approxOut = Math.max(0, thread.tokens_used - approxCached - approxIn)
      addUsage(usageMap, 'codex', thread.model ?? 'gpt-5-codex', approxIn, approxOut, approxCached)
    }

    if (usageMap.size > 0) {
      const startedAt =
        rolloutParsed?.startedAt ??
        (thread.created_at > 0 ? new Date(thread.created_at * 1000).toISOString() : null)
      const endedAt =
        rolloutParsed?.endedAt ??
        (thread.updated_at > 0 ? new Date(thread.updated_at * 1000).toISOString() : startedAt)
      sessions.push({
        harness: 'codex',
        sessionId: `codex:${thread.id}`,
        startedAt,
        endedAt,
        branch: thread.git_branch ?? null,
        humanTurns: rolloutParsed?.humanTurns ?? 1,
        perModel: [...usageMap.values()],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  }

  // 2. Also scan any rollout files (.jsonl and .jsonl.zst) not indexed in state_5.sqlite.
  const files = await walkSessionFiles(CODEX_SESSIONS_DIR)
  for (const file of files) {
    if (seenRollouts.has(file)) continue
    const parsed = await parseCodexRollout(file, 'gpt-5-codex')
    if (!parsed || parsed.perModel.length === 0) continue
    sessions.push({
      harness: 'codex',
      sessionId: `codex:${
        file
          .split('/')
          .at(-1)
          ?.replace(/\.jsonl(?:\.zst)?$/, '') ?? file
      }`,
      startedAt: parsed.startedAt,
      endedAt: parsed.endedAt,
      branch: parsed.branch,
      humanTurns: parsed.humanTurns,
      perModel: parsed.perModel,
      rawSearchText: [...new Set([file, ...parsed.hints])].join(' ').toLowerCase(),
    })
  }

  return sessions
}

async function parseCodexRollout(
  filePath: string,
  fallbackModel: string,
): Promise<{
  startedAt: string | null
  endedAt: string | null
  branch: string | null
  humanTurns: number
  perModel: ModelUsageBucket[]
  hints: string[]
} | null> {
  const text = await readMaybeZstText(filePath)
  if (!text) return null

  let inputTokens = 0
  let outputTokens = 0
  let cachedTokens = 0
  let startedAt: string | null = null
  let endedAt: string | null = null
  let branch: string | null = null
  let humanTurns = 0
  let model = fallbackModel
  const hints: string[] = []

  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      const ts = typeof obj.timestamp === 'string' ? obj.timestamp : null
      if (ts) {
        if (!startedAt) startedAt = ts
        endedAt = ts
      }
      const payload = obj.payload as Record<string, unknown> | undefined
      if (obj.type === 'session_meta' && payload) {
        if (typeof payload.cwd === 'string') hints.push(payload.cwd, ...extractHints(payload.cwd))
        const git = payload.git as Record<string, unknown> | undefined
        if (typeof git?.branch === 'string') {
          branch = git.branch
          hints.push(git.branch)
        }
        if (typeof git?.repository_url === 'string') hints.push(git.repository_url)
      }
      if (payload?.type === 'thread_settings_applied') {
        const settings = payload.thread_settings as Record<string, unknown> | undefined
        if (typeof settings?.model === 'string' && settings.model.trim()) model = settings.model
      }
      if (payload?.type === 'token_count') {
        const info = payload.info as Record<string, unknown> | undefined
        const total = info?.total_token_usage as Record<string, unknown> | undefined
        if (total) {
          inputTokens = Math.max(inputTokens, Number(total.input_tokens ?? 0))
          outputTokens = Math.max(outputTokens, Number(total.output_tokens ?? 0))
          cachedTokens = Math.max(cachedTokens, Number(total.cached_input_tokens ?? 0))
        }
      }
      if (payload?.type === 'message' && Array.isArray(payload.content)) {
        if (payload.role === 'user') humanTurns += 1
        hints.push(...extractHints(JSON.stringify(payload.content)))
      }
    } catch {
      // ignore
    }
  }

  const usageMap = new Map<string, ModelUsageBucket>()
  if (inputTokens > 0 || outputTokens > 0) {
    // OpenAI/Codex `input_tokens` includes `cached_input_tokens`; subtract cached so we don't double-bill.
    const uncachedInput = Math.max(0, inputTokens - cachedTokens)
    addUsage(usageMap, 'codex', model, uncachedInput, outputTokens, cachedTokens)
  }
  return {
    startedAt,
    endedAt,
    branch,
    humanTurns,
    perModel: [...usageMap.values()],
    hints,
  }
}

async function scanOpenCodeSessions(): Promise<SessionUsage[]> {
  const sessions: SessionUsage[] = []
  let db: Database
  try {
    db = new Database(OPENCODE_DB, { readonly: true })
  } catch {
    return []
  }

  try {
    const sessionRows = db
      .query<OpenCodeSessionRow, []>(
        'SELECT id, parent_id, directory, title, time_created, time_updated FROM session',
      )
      .all()
    if (sessionRows.length === 0) return []

    const byId = new Map(sessionRows.map((s) => [s.id, s]))
    const rootOf = (id: string): string => {
      let cur = id
      const seen = new Set<string>()
      while (true) {
        if (seen.has(cur)) break
        seen.add(cur)
        const parent = byId.get(cur)?.parent_id
        if (!parent || !byId.has(parent)) break
        cur = parent
      }
      return cur
    }

    const usageRows = db
      .query<OpenCodeUsageRow, []>(
        `SELECT session_id,
                json_extract(data, '$.modelID') AS model,
                count(*) AS calls,
                sum(coalesce(json_extract(data, '$.tokens.input'), 0)) AS tokens_input,
                sum(coalesce(json_extract(data, '$.tokens.output'), 0) + coalesce(json_extract(data, '$.tokens.reasoning'), 0)) AS tokens_output,
                sum(coalesce(json_extract(data, '$.tokens.cache.read'), 0)) AS tokens_cached,
                sum(coalesce(json_extract(data, '$.cost'), 0)) AS cost_usd
           FROM message
          WHERE json_extract(data, '$.role') = 'assistant'
          GROUP BY session_id, model`,
      )
      .all()

    const turnRows = db
      .query<OpenCodeTurnRow, []>(
        `SELECT session_id, count(*) AS user_turns
           FROM message
          WHERE json_extract(data, '$.role') = 'user'
          GROUP BY session_id`,
      )
      .all()

    const turnsBySession = new Map(turnRows.map((r) => [r.session_id, r.user_turns]))
    const usageByRoot = new Map<string, Map<string, ModelUsageBucket>>()
    const hintsByRoot = new Map<string, string[]>()
    const spanByRoot = new Map<string, { start: number; end: number }>()

    for (const row of sessionRows) {
      const rootId = rootOf(row.id)
      const list = hintsByRoot.get(rootId) ?? []
      if (row.directory) list.push(row.directory, ...extractHints(row.directory))
      if (row.title) list.push(row.title, ...extractHints(row.title))
      hintsByRoot.set(rootId, list)

      const curSpan = spanByRoot.get(rootId)
      if (!curSpan) {
        spanByRoot.set(rootId, { start: row.time_created, end: row.time_updated })
      } else {
        curSpan.start = Math.min(curSpan.start, row.time_created)
        curSpan.end = Math.max(curSpan.end, row.time_updated)
      }
    }

    for (const u of usageRows) {
      if (!u.model || (u.tokens_input <= 0 && u.tokens_output <= 0 && u.tokens_cached <= 0)) {
        continue
      }
      const rootId = rootOf(u.session_id)
      let map = usageByRoot.get(rootId)
      if (!map) {
        map = new Map<string, ModelUsageBucket>()
        usageByRoot.set(rootId, map)
      }
      const exactCostMicros = u.cost_usd > 0 ? Math.round(u.cost_usd * 1_000_000) : null
      addUsage(
        map,
        'opencode',
        u.model,
        Math.max(0, Math.round(u.tokens_input)),
        Math.max(0, Math.round(u.tokens_output)),
        Math.max(0, Math.round(u.tokens_cached)),
        exactCostMicros,
      )
      // Preserve actual LLM call count from aggregated SQL group.
      const normalizedModel = shortModelName(sanitizeModelName(u.model))
      const bucket = map.get(`opencode::${normalizedModel}`)
      if (bucket && u.calls > 1) {
        bucket.calls += u.calls - 1
      }
    }

    for (const [rootId, map] of usageByRoot.entries()) {
      if (map.size === 0) continue
      const span = spanByRoot.get(rootId)
      const hints = hintsByRoot.get(rootId) ?? []
      sessions.push({
        harness: 'opencode',
        sessionId: `opencode:${rootId}`,
        startedAt: span ? new Date(span.start).toISOString() : null,
        endedAt: span ? new Date(span.end).toISOString() : null,
        branch: null,
        humanTurns: turnsBySession.get(rootId) ?? 0,
        perModel: [...map.values()],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  } finally {
    db.close()
  }

  return sessions
}

async function scanPiSessions(): Promise<SessionUsage[]> {
  const files = await walkSessionFiles(PI_SESSIONS_DIR)
  const sessions: SessionUsage[] = []
  for (const file of files) {
    const text = await readMaybeZstText(file)
    if (!text) continue
    const usageMap = new Map<string, ModelUsageBucket>()
    let startedAt: string | null = null
    let endedAt: string | null = null
    let activeModel = 'gpt-5-codex'
    let humanTurns = 0
    const hints: string[] = [file]

    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        const ts = typeof obj.timestamp === 'string' ? obj.timestamp : null
        if (ts) {
          if (!startedAt) startedAt = ts
          endedAt = ts
        }
        if (obj.type === 'session' && typeof obj.cwd === 'string') {
          hints.push(obj.cwd, ...extractHints(obj.cwd))
        }
        if (obj.type === 'model_change' && typeof obj.modelId === 'string' && obj.modelId.trim()) {
          activeModel = obj.modelId.trim()
        }
        if (obj.type === 'message' && obj.message && typeof obj.message === 'object') {
          const msg = obj.message as Record<string, unknown>
          if (msg.role === 'user') humanTurns += 1
          if (typeof msg.content === 'string') {
            hints.push(...extractHints(msg.content))
          } else if (Array.isArray(msg.content)) {
            hints.push(...extractHints(JSON.stringify(msg.content)))
          }
          const usage = msg.usage as Record<string, unknown> | undefined
          if (usage && typeof usage === 'object') {
            const inp = typeof usage.input === 'number' ? usage.input : 0
            const out = typeof usage.output === 'number' ? usage.output : 0
            const cached = typeof usage.cacheRead === 'number' ? usage.cacheRead : 0
            const costObj = usage.cost as Record<string, unknown> | undefined
            const exactCostUsd =
              costObj && typeof costObj.total === 'number' && Number.isFinite(costObj.total)
                ? Math.round(costObj.total * 1_000_000)
                : null
            const model =
              typeof msg.model === 'string' && msg.model.trim() ? msg.model.trim() : activeModel
            if (inp > 0 || out > 0 || cached > 0) {
              addUsage(usageMap, 'pi', model, inp, out, cached, exactCostUsd)
            }
          }
        }
      } catch {
        // ignore
      }
    }

    if (usageMap.size > 0) {
      sessions.push({
        harness: 'pi',
        sessionId: `pi:${
          file
            .split('/')
            .at(-1)
            ?.replace(/\.jsonl(?:\.zst)?$/, '') ?? file
        }`,
        startedAt,
        endedAt,
        branch: null,
        humanTurns,
        perModel: [...usageMap.values()],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  }
  return sessions
}

async function indexLocalPlanAndReviewArtifacts(
  stateRoot: string,
): Promise<Map<string, ArtifactEvidence>> {
  const index = new Map<string, ArtifactEvidence>()
  for (const baseDir of ['workspaces', 'projects']) {
    const root = join(stateRoot, baseDir)
    const wsNames = await readdir(root).catch(() => [] as string[])
    for (const wsKey of wsNames) {
      const wsDir = join(root, wsKey)
      const repoNames = await readdir(wsDir).catch(() => [] as string[])
      for (const repoSlug of repoNames) {
        const key = `${wsKey}::${repoSlug}`
        let bucket = index.get(key)
        if (!bucket) {
          bucket = { planSlugs: new Map(), reviewSlugs: new Map() }
          index.set(key, bucket)
        }
        const plansDir = join(wsDir, repoSlug, 'plans')
        const planEntries = await readdir(plansDir).catch(() => [] as string[])
        for (const pSlug of planEntries) {
          const revDir = join(plansDir, pSlug, 'revisions')
          const revs = await readdir(revDir).catch(() => [] as string[])
          bucket.planSlugs.set(pSlug.toLowerCase(), {
            path: `plans/${pSlug}/PLAN.md`,
            revisions: revs.filter((f) => f.endsWith('.md')).length,
          })
        }
        const reviewsDir = join(wsDir, repoSlug, 'reviews')
        const reviewEntries = await readdir(reviewsDir).catch(() => [] as string[])
        for (const rSlug of reviewEntries) {
          bucket.reviewSlugs.set(rSlug.toLowerCase(), {
            path: `reviews/${rSlug}/REVIEW.md`,
          })
        }
      }
    }
  }
  return index
}

function findMatchedLocalArtifacts(
  artifacts: ArtifactEvidence | undefined,
  issueLower: string,
  slugCore: string,
  branchCore: string,
): {
  matchedPlan: { path: string; revisions: number } | null
  matchedReview: { path: string } | null
} {
  if (!artifacts) return { matchedPlan: null, matchedReview: null }
  const matchesArtifact = (artSlug: string): boolean =>
    Boolean(
      (issueLower && artSlug.includes(issueLower)) ||
      (slugCore.length >= 4 && artSlug.includes(slugCore)) ||
      (branchCore.length >= 4 && artSlug.includes(branchCore)),
    )
  let matchedPlan: { path: string; revisions: number } | null = null
  let matchedReview: { path: string } | null = null
  for (const [k, v] of artifacts.planSlugs.entries()) {
    if (matchesArtifact(k) && (!matchedPlan || v.revisions > matchedPlan.revisions)) {
      matchedPlan = v
    }
  }
  for (const [k, v] of artifacts.reviewSlugs.entries()) {
    if (matchesArtifact(k)) {
      matchedReview = v
      break
    }
  }
  return { matchedPlan, matchedReview }
}

function classifyLocalFlowRun(input: {
  flowName: string
  workspaceKey: string | null
  repoSlug: string | null
  slug: string
  issueRef: string | null
  branchName: string | null
  importedFrom: string | null
  matchedSessions: readonly SessionUsage[]
  modelUsage: readonly ModelUsageBucket[]
  artifactIndex: ReadonlyMap<string, ArtifactEvidence>
}): {
  ownerType: 'user' | 'team'
  ownerUserId: string | null
  ownerTeamId: string | null
  humanContribution: 'autonomous' | 'light_steering' | 'co_authored' | 'human_led'
  attributionJson: Record<string, unknown>
} {
  const scopeKey = `${input.workspaceKey ?? ''}::${input.repoSlug ?? ''}`
  const slugCore = input.slug
    .replace(/^\d{6}-/, '')
    .replace(/^(?:autospec|autoplan|autoreview|autofix|automerge|autoblame)-/, '')
  const issueLower = input.issueRef?.toLowerCase() ?? ''
  const branchCore = input.branchName?.split('/').at(-1)?.toLowerCase() ?? ''

  const { matchedPlan, matchedReview } = findMatchedLocalArtifacts(
    input.artifactIndex.get(scopeKey),
    issueLower,
    slugCore,
    branchCore,
  )

  const humanTurns = input.matchedSessions.reduce((sum, s) => sum + s.humanTurns, 0)
  const evidence: string[] = []
  if (matchedPlan) {
    evidence.push(`plan:${matchedPlan.path}`)
    if (matchedPlan.revisions > 0) evidence.push(`revisions:${matchedPlan.revisions}`)
  }
  if (matchedReview) evidence.push(`review:${matchedReview.path}`)
  if (input.issueRef) evidence.push(`ticket:${input.issueRef}`)
  if (humanTurns > 0) evidence.push(`session:${humanTurns}_human_turns`)

  let humanContribution: 'autonomous' | 'light_steering' | 'co_authored' | 'human_led'
  let ownerType: 'user' | 'team'
  let humanShare: number

  if (humanTurns >= 12 || (matchedPlan && matchedPlan.revisions >= 3 && Boolean(matchedReview))) {
    humanContribution = 'human_led'
    ownerType = 'user'
    humanShare = 0.65
  } else if (
    (matchedPlan && matchedPlan.revisions >= 1) ||
    (matchedReview && humanTurns >= 3) ||
    humanTurns >= 4
  ) {
    humanContribution = 'co_authored'
    ownerType = 'user'
    humanShare = 0.45
  } else if (humanTurns >= 2 || matchedPlan || matchedReview) {
    humanContribution = 'light_steering'
    ownerType = input.flowName === 'autoreview' || input.flowName === 'automerge' ? 'team' : 'user'
    humanShare = 0.2
  } else {
    humanContribution = 'autonomous'
    ownerType = 'team'
    humanShare = 0.0
  }

  const primaryModel = input.modelUsage[0]
  const contributors: Array<Record<string, unknown>> = []
  if (humanShare > 0) {
    contributors.push({
      type: 'human',
      userId: 'local',
      roles: matchedPlan ? ['planner', 'steering'] : ['steering'],
      share: humanShare,
    })
  }
  const botShare = Math.round((1 - humanShare) * 100) / 100
  if (botShare > 0) {
    const botPrincipalId = input.importedFrom
      ? (primaryModel?.harness ?? input.importedFrom)
      : 'difflab-io'
    contributors.push({
      type: 'bot',
      principalId: botPrincipalId,
      ...(primaryModel?.harness ? { harness: primaryModel.harness } : {}),
      ...(primaryModel?.model ? { model: primaryModel.model } : {}),
      roles: ['implementer', 'executor'],
      share: botShare,
    })
  }

  return {
    ownerType,
    ownerUserId: ownerType === 'user' ? 'local' : null,
    ownerTeamId: ownerType === 'team' ? 'team' : null,
    humanContribution,
    attributionJson: {
      contributors,
      evidence,
    },
  }
}

async function writeImportInventory(sqlite: Database, stateRoot: string): Promise<void> {
  type InventoryRunRow = {
    id: string
    started_at: string
    workspace_key: string | null
    repo_slug: string | null
    flow_name: string
    status: string
    branch_name: string | null
    external_pr_ref: string | null
    external_issue_ref: string | null
    cost_usd_micros: number | null
    owner_type: string
    metrics_json: string | null
    harnesses: string | null
    models: string | null
  }

  const allRuns = sqlite
    .query<InventoryRunRow, []>(
      `SELECT r.id, r.started_at, r.workspace_key, r.repo_slug, r.flow_name, r.status,
              r.branch_name, r.external_pr_ref, r.external_issue_ref, r.cost_usd_micros,
              r.owner_type, r.metrics_json,
              group_concat(DISTINCT u.harness) AS harnesses,
              group_concat(DISTINCT u.model) AS models
         FROM flow_runs r
         LEFT JOIN flow_run_model_usage u ON u.flow_run_id = r.id
        GROUP BY r.id
        ORDER BY r.started_at DESC`,
    )
    .all()

  const importedRows = allRuns.filter((r) => {
    if (!r.metrics_json) return false
    try {
      const m = JSON.parse(r.metrics_json) as Record<string, unknown>
      return m.imported === true || typeof m.importedFrom === 'string'
    } catch {
      return false
    }
  })

  if (importedRows.length === 0) return

  const importsDir = join(stateRoot, 'imports')
  await mkdir(importsDir, { recursive: true })

  // 1. Monthly reconciliation coverage table (all runs vs. imported)
  const monthly = new Map<
    string,
    {
      runs: number
      imported: number
      withBranch: number
      withPr: number
      mergedPrs: number
      withIssue: number
      withSession: number
      costMicros: number
    }
  >()
  for (const r of allRuns) {
    const ym = r.started_at.slice(0, 7)
    const m = r.metrics_json ? (JSON.parse(r.metrics_json) as Record<string, unknown>) : {}
    const isImp = m.imported === true || typeof m.importedFrom === 'string'
    const cur = monthly.get(ym) ?? {
      runs: 0,
      imported: 0,
      withBranch: 0,
      withPr: 0,
      mergedPrs: 0,
      withIssue: 0,
      withSession: 0,
      costMicros: 0,
    }
    cur.runs += 1
    if (isImp) cur.imported += 1
    if (r.branch_name) cur.withBranch += 1
    if (r.external_pr_ref) cur.withPr += 1
    if (typeof m.prsMerged === 'number' && m.prsMerged > 0) cur.mergedPrs += 1
    if (r.external_issue_ref) cur.withIssue += 1
    if (r.harnesses) cur.withSession += 1
    cur.costMicros += r.cost_usd_micros ?? 0
    monthly.set(ym, cur)
  }

  // 2. Workspace / repo mapping summary for imported runs
  const byRepo = new Map<
    string,
    { workspace: string; repoSlug: string; runs: number; withPr: number; withIssue: number }
  >()
  const itemizedJson: Array<Record<string, unknown>> = []

  for (const r of importedRows) {
    const m = r.metrics_json ? (JSON.parse(r.metrics_json) as Record<string, unknown>) : {}
    const ws = r.workspace_key ?? 'UNSCOPED'
    const repo = r.repo_slug ?? 'unknown'
    const key = `${ws}::${repo}`
    const bucket = byRepo.get(key) ?? {
      workspace: ws,
      repoSlug: repo,
      runs: 0,
      withPr: 0,
      withIssue: 0,
    }
    bucket.runs += 1
    if (r.external_pr_ref) bucket.withPr += 1
    if (r.external_issue_ref) bucket.withIssue += 1
    byRepo.set(key, bucket)

    itemizedJson.push({
      id: r.id,
      date: r.started_at.slice(0, 10),
      workspace: ws,
      repoSlug: repo,
      flowName: r.flow_name,
      status: r.status,
      ownerType: r.owner_type,
      branch: r.branch_name,
      prUrl: r.external_pr_ref,
      issueRef: r.external_issue_ref,
      harnesses: r.harnesses ? r.harnesses.split(',') : [],
      models: r.models ? r.models.split(',') : [],
      costUsd: Math.round(((r.cost_usd_micros ?? 0) / 1_000_000) * 100) / 100,
      importedFrom: m.importedFrom ?? 'legacy',
      legacySourcePath: m.legacySourcePath ?? null,
      compatibilityNotes: Array.isArray(m.compatibilityNotes) ? m.compatibilityNotes : [],
    })
  }

  const esc = (v: unknown): string => String(v ?? '—').replaceAll('|', '\\|')

  const mdLines: string[] = [
    '# Difflab Import Inventory',
    '',
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Store:** \`${stateRoot}\``,
    `- **Total runs:** ${allRuns.length} (${importedRows.length} imported, ${allRuns.length - importedRows.length} native)`,
    '',
    '## Monthly Reconciliation Coverage',
    '',
    '| Month | Runs | Imported | With Branch | With PR | Merged PRs | With Issue | With Session | Est. Spend |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...[...monthly.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([ym, s]) =>
          `| ${ym} | ${s.runs} | ${s.imported} | ${s.withBranch} | ${s.withPr} | ${s.mergedPrs} | ${s.withIssue} | ${s.withSession} | $${(s.costMicros / 1_000_000).toFixed(2)} |`,
      ),
    '',
    '## Imported Workspace & Repository Mapping',
    '',
    '| Workspace | Repository | Imported Runs | With PR | With Issue |',
    '| --- | --- | ---: | ---: | ---: |',
    ...[...byRepo.values()]
      .sort((a, b) => a.workspace.localeCompare(b.workspace) || b.runs - a.runs)
      .map(
        (r) =>
          `| ${esc(r.workspace)} | \`${esc(r.repoSlug)}\` | ${r.runs} | ${r.withPr} | ${r.withIssue} |`,
      ),
    '',
    `## Itemized Imported Runs (${importedRows.length})`,
    '',
    '| Date | Workspace | Repo | Flow | Status | Branch | PR | Issue | Harness | Spend | Legacy Source | Notes |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | --- | --- |',
    ...itemizedJson.map((item) => {
      const repoShort = String(item.repoSlug).split('--').at(-1) ?? String(item.repoSlug)
      const prCell = item.prUrl
        ? `[#${String(item.prUrl).split('/').at(-1)}](${String(item.prUrl)})`
        : '—'
      const notes = (item.compatibilityNotes as string[]).join('; ')
      return `| ${esc(item.date)} | ${esc(item.workspace)} | ${esc(repoShort)} | ${esc(item.flowName)} | ${esc(item.status)} | ${esc(item.branch)} | ${prCell} | ${esc(item.issueRef)} | ${esc((item.harnesses as string[]).join(', ') || 'unrecorded')} | $${Number(item.costUsd).toFixed(2)} | \`${esc(item.legacySourcePath)}\` | ${esc(notes)} |`
    }),
    '',
  ]

  await writeFile(join(importsDir, 'inventory.md'), mdLines.join('\n'), 'utf8')
  await writeFile(
    join(importsDir, 'inventory.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        stateRoot,
        totalRuns: allRuns.length,
        importedRuns: importedRows.length,
        monthly: Object.fromEntries([...monthly.entries()].sort()),
        repos: [...byRepo.values()],
        items: itemizedJson,
      },
      null,
      2,
    ),
    'utf8',
  )
  console.log(`Wrote import inventory to ${join(importsDir, 'inventory.md')}`)
}

await main()
