// Constants -------------------------------------------------------------------
/** Canonical metadata for well-known coding agent harnesses and runtimes. */
export const COMMON_HARNESSES: Readonly<
  Record<string, { label: string; color: string; aliases: readonly string[] }>
> = {
  agy: {
    label: 'Agy',
    color: '#38bdf8',
    aliases: ['antigravity', 'antigravity-cli', 'agy-cli', 'jules'],
  },
  'claude-code': {
    label: 'Claude Code',
    color: '#f59e0b',
    aliases: ['claude', 'claude_code', 'claude-remote', 'claudecode'],
  },
  codex: {
    label: 'Codex',
    color: '#2dd4bf',
    aliases: ['openai-codex', 'codex-cli', 'gpt'],
  },
  cursor: {
    label: 'Cursor',
    color: '#a78bfa',
    aliases: ['cursor-agent', 'cursor-remote', 'cursor-cli'],
  },
  opencode: {
    label: 'OpenCode',
    color: '#f472b6',
    aliases: ['open-code'],
  },
  pi: {
    label: 'Pi',
    color: '#e879f9',
    aliases: ['diffpi', 'pi-coding-agent'],
  },
  openrouter: {
    label: 'OpenRouter',
    color: '#f43f5e',
    aliases: ['open-router'],
  },
  copilot: {
    label: 'Copilot',
    color: '#818cf8',
    aliases: ['github-copilot', 'copilot-cli', 'copilot-workspace'],
  },
  'gemini-cli': {
    label: 'Gemini CLI',
    color: '#22d3ee',
    aliases: ['gemini', 'gemini_cli'],
  },
  'grok-build': {
    label: 'Grok Build',
    color: '#fb923c',
    aliases: ['grokbuild', 'grok'],
  },
  aider: {
    label: 'Aider',
    color: '#34d399',
    aliases: [],
  },
  windsurf: {
    label: 'Windsurf',
    color: '#60a5fa',
    aliases: ['codeium'],
  },
  cline: {
    label: 'Cline',
    color: '#c084fc',
    aliases: [],
  },
  roo: {
    label: 'Roo Code',
    color: '#fb7185',
    aliases: ['roo-code', 'roocode'],
  },
  amp: {
    label: 'Amp',
    color: '#facc15',
    aliases: ['ampcode'],
  },
  goose: {
    label: 'Goose',
    color: '#a3e635',
    aliases: [],
  },
  devin: {
    label: 'Devin',
    color: '#e879f9',
    aliases: [],
  },
  difflab: {
    label: 'Difflab',
    color: '#94a3b8',
    aliases: ['difflab-io'],
  },
}

const HARNESS_ALIAS_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const [slug, meta] of Object.entries(COMMON_HARNESSES)) {
    map.set(slug, slug)
    for (const alias of meta.aliases) {
      map.set(alias, slug)
    }
  }
  return map
})()

// Types -----------------------------------------------------------------------
/** Minimal flow run shape needed to extract normalized harness and model attribution. */
export type RunIdentitySource = {
  metricsJson?: string | null
  attributionJson?: string | null
}

// API -------------------------------------------------------------------------
/** Normalize a raw harness or agent runtime string into a canonical slug (or `null` if unset). */
export function normalizeHarnessName(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!cleaned || cleaned === 'unknown' || cleaned === 'none' || cleaned === 'unrecorded') {
    return null
  }
  return HARNESS_ALIAS_MAP.get(cleaned) ?? cleaned
}

/** Format a canonical harness slug into its human-readable label. */
export function formatHarnessLabel(slug: string): string {
  if (slug === 'unrecorded') return 'Unrecorded'
  const canonical = normalizeHarnessName(slug)
  if (canonical && COMMON_HARNESSES[canonical]) {
    return COMMON_HARNESSES[canonical].label
  }
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ')
}

/** Return the pinned categorical color for a known harness slug, or `null` if unpinned. */
export function pinnedHarnessColor(slug: string): string | null {
  const canonical = normalizeHarnessName(slug)
  if (!canonical) return null
  return COMMON_HARNESSES[canonical]?.color ?? null
}

/** Shorten and sanitize provider-prefixed model names for compact filters, tables, and badges. */
export function shortModelName(model: string): string {
  const stripped = model
    .split(/\.\s|\n/)[0]!
    .replace(/^anthropic\//i, '')
    .replace(/^google\//i, '')
    .replace(/^openai\//i, '')
    .replace(/\s*\((?:low|medium|high|thinking|fast|default)\)\s*$/i, '')
    .replace(/-(?:low|medium|high)$/i, '')
    .trim()
  if (/\s/.test(stripped)) {
    return stripped
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }
  return stripped
}

/** Extract the canonical harness slug from `metricsJson` or `attributionJson.contributors`. */
export function extractRunHarness(run: RunIdentitySource): string | null {
  const metrics = parseJsonObject(run.metricsJson)
  const fromMetrics =
    typeof metrics.harness === 'string'
      ? normalizeHarnessName(metrics.harness)
      : typeof metrics.agent === 'string'
        ? normalizeHarnessName(metrics.agent)
        : null
  if (fromMetrics) return fromMetrics

  const attribution = parseJsonObject(run.attributionJson)
  if (Array.isArray(attribution.contributors)) {
    for (const entry of attribution.contributors) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).harness === 'string'
      ) {
        const normalized = normalizeHarnessName(
          (entry as Record<string, unknown>).harness as string,
        )
        if (normalized) return normalized
      }
    }
  }
  return null
}

/** Extract deduplicated normalized model names from `metricsJson` and `attributionJson.contributors`. */
export function extractRunModels(run: RunIdentitySource): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const add = (raw: unknown) => {
    if (typeof raw !== 'string') return
    const name = shortModelName(raw)
    if (!name || name === 'unrecorded' || seen.has(name)) return
    seen.add(name)
    result.push(name)
  }

  const metrics = parseJsonObject(run.metricsJson)
  if (Array.isArray(metrics.models)) {
    for (const model of metrics.models) add(model)
  } else if (typeof metrics.model === 'string') {
    add(metrics.model)
  }

  const attribution = parseJsonObject(run.attributionJson)
  if (Array.isArray(attribution.contributors)) {
    for (const entry of attribution.contributors) {
      if (entry && typeof entry === 'object') {
        add((entry as Record<string, unknown>).model)
      }
    }
  }

  return result
}

// Helpers ---------------------------------------------------------------------
function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}
