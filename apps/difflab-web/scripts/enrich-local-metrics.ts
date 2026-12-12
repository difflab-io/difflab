import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { loadDifflabConfig } from 'difflab-config'
import {
  backfillLocalFlowRuns,
  DifflabDb,
  estimateModelCostUsdMicros,
  normalizeFlowName,
  resolveModelPricing,
} from 'difflab-db'

// Constants -------------------------------------------------------------------
const AGY_BRAIN_DIR = join(homedir(), '.gemini', 'antigravity-cli', 'brain')
const CLAUDE_PROJECTS_DIR = join(homedir(), '.claude', 'projects')
const CODEX_SESSIONS_DIR = join(homedir(), '.codex', 'sessions')
const FIX_PR_TITLE_PATTERN = /^(fix|bugfix|hotfix|revert)\b|\brevert\b|\bbug\b/i
const LINEAR_KEY_PATTERN = /\b((?:DIFF|CLO|HYPE|READ|OH)-\d+)\b/

// Types -----------------------------------------------------------------------
type FlowRunRow = {
  id: string
  workspace_key: string | null
  repo_slug: string | null
  flow_name: string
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
  reviewCycles: number
  isFix: boolean
  issueKey: string | null
}

type SessionUsage = {
  harness: 'agy' | 'claude' | 'codex'
  sessionId: string
  startedAt: string | null
  endedAt: string | null
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  costUsdMicros: number
  models: string[]
  rawSearchText: string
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
        'SELECT id, workspace_key, repo_slug, flow_name, external_pr_ref, external_issue_ref, started_at, ended_at, tokens_input, metrics_json FROM flow_runs ORDER BY started_at DESC',
      )
      .all()

    const uniquePrUrls = [
      ...new Set(rows.map((r) => r.external_pr_ref).filter(Boolean) as string[]),
    ]
    const prMap = new Map<string, PrInfo>()
    for (let i = 0; i < uniquePrUrls.length; i += 8) {
      const batch = uniquePrUrls.slice(i, i + 8)
      const fetched = await Promise.all(batch.map((url) => fetchPrInfo(url)))
      for (const info of fetched) {
        if (info) prMap.set(info.url, info)
      }
    }

    const [agy, claude, codex] = await Promise.all([
      scanAgySessions(),
      scanClaudeSessions(),
      scanCodexSessions(),
    ])
    const allSessions = [...agy, ...claude, ...codex]
    const usedSessions = new Set<string>()

    const updateStmt = sqlite.prepare(
      'UPDATE flow_runs SET flow_name = ?, external_issue_ref = ?, tokens_input = ?, tokens_output = ?, tokens_cached = ?, cost_usd_micros = ?, metrics_json = ? WHERE id = ?',
    )

    let prsMerged = 0
    let linesAdded = 0
    let linesDeleted = 0
    let bugsTracked = 0
    let sessionsMatched = 0
    let totalCostMicros = 0

    for (const row of rows) {
      const metrics = row.metrics_json
        ? (JSON.parse(row.metrics_json) as Record<string, unknown>)
        : {}
      const slug = typeof metrics.flowSlug === 'string' ? metrics.flowSlug.toLowerCase() : ''
      const repoShort = row.repo_slug?.split('--').at(-1)?.toLowerCase() ?? ''
      let issueRef = row.external_issue_ref === 'SHA-256' ? null : row.external_issue_ref

      const pr = row.external_pr_ref ? prMap.get(row.external_pr_ref) : undefined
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

      const matched = matchSession(row, slug, repoShort, allSessions, usedSessions)
      let tokIn: number | null = row.tokens_input
      let tokOut: number | null = null
      let tokCached: number | null = null
      let costMicros: number | null = null
      if (matched) {
        usedSessions.add(matched.sessionId)
        sessionsMatched += 1
        tokIn = matched.inputTokens
        tokOut = matched.outputTokens
        tokCached = matched.cachedTokens
        costMicros = matched.costUsdMicros
        totalCostMicros += costMicros
        metrics.sessionId = matched.sessionId
        metrics.harness = matched.harness
        metrics.models = matched.models
      }

      updateStmt.run(
        normalizeFlowName(row.flow_name),
        issueRef,
        tokIn,
        tokOut,
        tokCached,
        costMicros,
        JSON.stringify(metrics),
        row.id,
      )
    }

    console.log(
      `Enriched ${rows.length} runs: ${prsMerged} merged PRs (+${linesAdded}/-${linesDeleted} LOC), ${bugsTracked} bugs/defects, ${sessionsMatched} sessions matched ($${(totalCostMicros / 1_000_000).toFixed(2)} est. spend).`,
    )
  } finally {
    sqlite.close()
  }
}

// Helpers ---------------------------------------------------------------------
function matchSession(
  row: FlowRunRow,
  slug: string,
  repoShort: string,
  sessions: readonly SessionUsage[],
  used: ReadonlySet<string>,
): SessionUsage | undefined {
  const prLower = row.external_pr_ref?.toLowerCase() ?? ''
  if (prLower) {
    const byPr = sessions.find((s) => !used.has(s.sessionId) && s.rawSearchText.includes(prLower))
    if (byPr) return byPr
  }
  if (slug && repoShort) {
    const bySlug = sessions.find(
      (s) =>
        !used.has(s.sessionId) &&
        s.rawSearchText.includes(slug) &&
        s.rawSearchText.includes(repoShort),
    )
    if (bySlug) return bySlug
  }
  if (repoShort) {
    const runStart = Date.parse(row.started_at)
    const runEnd = Date.parse(row.ended_at ?? row.started_at)
    return sessions.find((s) => {
      if (used.has(s.sessionId) || !s.startedAt || !s.endedAt) return false
      if (!s.rawSearchText.includes(repoShort)) return false
      const sStart = Date.parse(s.startedAt)
      const sEnd = Date.parse(s.endedAt)
      return sStart <= runEnd + 3_600_000 && sEnd >= runStart - 3_600_000
    })
  }
  return undefined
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
        '{state: .state, merged: .merged, additions: .additions, deletions: .deletions, title: .title}',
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
    }
    const revProc = Bun.spawn(
      ['gh', 'api', `repos/${owner}/${repo}/pulls/${numStr}/reviews`, '--jq', 'length'],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const revOut = await new Response(revProc.stdout).text()
    await revProc.exited
    const revCount = Number.parseInt(revOut.trim(), 10)
    const title = data.title ?? ''
    const issueMatch = LINEAR_KEY_PATTERN.exec(title)
    return {
      url,
      state: data.state,
      merged: Boolean(data.merged),
      additions: data.additions ?? 0,
      deletions: data.deletions ?? 0,
      title,
      reviewCycles: Number.isFinite(revCount) && revCount > 0 ? revCount : 1,
      isFix: FIX_PR_TITLE_PATTERN.test(title),
      issueKey: issueMatch?.[1] ?? null,
    }
  } catch {
    return null
  }
}

async function walkJsonl(dir: string, out: string[] = []): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walkJsonl(full, out)
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.push(full)
    }
  }
  return out
}

function extractHints(str: string): string[] {
  return (
    str.match(
      /https:\/\/github\.com\/[^\s"'`)>,]+\/pull\/\d+|\d{6}-[a-z0-9-]+|\/worktrees\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+|\/Projects\/[a-zA-Z0-9._-]+/g,
    ) ?? []
  )
}

function sanitizeModelName(raw: string): string {
  const cleaned = raw
    .split(/\.\s|\n/)[0]!
    .replace(/\s*\((?:low|medium|high|thinking|fast|default)\)\s*$/i, '')
    .trim()
  // Normalize space-separated display names (e.g. "Gemini 4 Carbon") to canonical kebab-case
  if (/\s/.test(cleaned)) {
    return cleaned
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }
  return cleaned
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
    let text: string
    try {
      text = await readFile(transcriptPath, 'utf8')
    } catch {
      continue
    }
    let inputTokens = 0
    let outputTokens = 0
    let cachedTokens = 0
    let costUsdMicros = 0
    let startedAt: string | null = null
    let endedAt: string | null = null
    let activeModel = 'gemini-4-neon-medium'
    const models = new Set<string>()
    const hints: string[] = []

    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        const ts = typeof obj.created_at === 'string' ? obj.created_at : null
        if (ts) {
          if (!startedAt) startedAt = ts
          endedAt = ts
        }
        if (typeof obj.content === 'string') {
          const sel = /Model Selection` from [^\n]+? to ([A-Za-z0-9 ()/_-]+?)(?:\.|\n|$)/.exec(
            obj.content,
          )
          const candidate = sel?.[1] ? sanitizeModelName(sel[1]) : null
          if (candidate && resolveModelPricing(candidate)) {
            activeModel = candidate
          }
          hints.push(...extractHints(obj.content))
        }
        if (Array.isArray(obj.tool_calls)) {
          hints.push(...extractHints(JSON.stringify(obj.tool_calls)))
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
          inputTokens += inp
          outputTokens += out
          cachedTokens += cached
          models.add(turnModel)
          const est = estimateModelCostUsdMicros({
            model: turnModel,
            tokensInput: inp,
            tokensOutput: out,
            tokensCached: cached,
          })
          if (est !== null) costUsdMicros += est
        }
      } catch {
        // ignore malformed line
      }
    }
    if (inputTokens > 0 || outputTokens > 0) {
      sessions.push({
        harness: 'agy',
        sessionId,
        startedAt,
        endedAt,
        inputTokens,
        outputTokens,
        cachedTokens,
        costUsdMicros,
        models: [...models],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  }
  return sessions
}

async function scanClaudeSessions(): Promise<SessionUsage[]> {
  const files = await walkJsonl(CLAUDE_PROJECTS_DIR)
  const sessions: SessionUsage[] = []
  for (const file of files) {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    let inputTokens = 0
    let outputTokens = 0
    let cachedTokens = 0
    let costUsdMicros = 0
    let startedAt: string | null = null
    let endedAt: string | null = null
    const models = new Set<string>()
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
        const msg = obj.message as Record<string, unknown> | undefined
        if (msg && typeof msg === 'object') {
          const model = typeof msg.model === 'string' ? msg.model : null
          const usage = msg.usage as Record<string, unknown> | undefined
          if (usage) {
            const inp = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0
            const out = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0
            const cached =
              typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0
            if (inp > 0 || out > 0 || cached > 0) {
              inputTokens += inp
              outputTokens += out
              cachedTokens += cached
              const effModel = model ?? 'claude-sonnet-4'
              models.add(effModel)
              const est = estimateModelCostUsdMicros({
                model: effModel,
                tokensInput: inp,
                tokensOutput: out,
                tokensCached: cached,
              })
              if (est !== null) costUsdMicros += est
            }
          }
          if (typeof msg.content === 'string') hints.push(...extractHints(msg.content))
        }
      } catch {
        // ignore
      }
    }
    if (inputTokens > 0 || outputTokens > 0) {
      sessions.push({
        harness: 'claude',
        sessionId:
          file
            .split('/')
            .at(-1)
            ?.replace(/\.jsonl$/, '') ?? file,
        startedAt,
        endedAt,
        inputTokens,
        outputTokens,
        cachedTokens,
        costUsdMicros,
        models: [...models],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  }
  return sessions
}

async function scanCodexSessions(): Promise<SessionUsage[]> {
  const files = await walkJsonl(CODEX_SESSIONS_DIR)
  const sessions: SessionUsage[] = []
  for (const file of files) {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    let inputTokens = 0
    let outputTokens = 0
    let cachedTokens = 0
    let startedAt: string | null = null
    let endedAt: string | null = null
    let model = 'gpt-5-codex'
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
        const payload = obj.payload as Record<string, unknown> | undefined
        if (payload?.type === 'thread_settings_applied') {
          const settings = payload.thread_settings as Record<string, unknown> | undefined
          if (typeof settings?.model === 'string') model = settings.model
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
      } catch {
        // ignore
      }
    }
    if (inputTokens > 0 || outputTokens > 0) {
      const est =
        estimateModelCostUsdMicros({
          model,
          tokensInput: inputTokens,
          tokensOutput: outputTokens,
          tokensCached: cachedTokens,
        }) ?? 0
      sessions.push({
        harness: 'codex',
        sessionId:
          file
            .split('/')
            .at(-1)
            ?.replace(/\.jsonl$/, '') ?? file,
        startedAt,
        endedAt,
        inputTokens,
        outputTokens,
        cachedTokens,
        costUsdMicros: est,
        models: [model],
        rawSearchText: [...new Set(hints)].join(' ').toLowerCase(),
      })
    }
  }
  return sessions
}

await main()
