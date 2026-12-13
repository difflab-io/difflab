import type { AgentCatalogEntry, HarnessCatalogEntry } from 'difflab-db'

// Types -----------------------------------------------------------------------
/** Minimal flow run shape needed to extract normalized harness and model attribution. */
export type RunIdentitySource = {
  metricsJson?: string | null
  attributionJson?: string | null
}

/** Resolved display metadata (label, color, icon) for a harness or bot principal. */
export type CatalogBadgeMeta = {
  slug: string
  label: string
  color: string | null
  iconUrl: string | null
}

// Constants -------------------------------------------------------------------
let harnessBySlug = new Map<string, HarnessCatalogEntry>()
let harnessAliasMap = new Map<string, string>()
let agentBySlug = new Map<string, AgentCatalogEntry>()
let agentAliasMap = new Map<string, string>()

// API -------------------------------------------------------------------------
/**
 * Hydrate the in-memory harness and agent lookup tables from DB-seeded catalog rows
 * (returned by `db.catalog.getSnapshot()` or `GET /api/metrics`).
 */
export function hydrateIdentityCatalog(catalog: {
  agents?: readonly AgentCatalogEntry[]
  harnesses?: readonly HarnessCatalogEntry[]
}): void {
  if (catalog.harnesses && catalog.harnesses.length > 0) {
    const nextBySlug = new Map<string, HarnessCatalogEntry>()
    const nextAliases = new Map<string, string>()
    for (const entry of catalog.harnesses) {
      nextBySlug.set(entry.slug, entry)
      nextAliases.set(entry.slug, entry.slug)
      for (const alias of entry.aliases) {
        nextAliases.set(alias.toLowerCase(), entry.slug)
      }
    }
    harnessBySlug = nextBySlug
    harnessAliasMap = nextAliases
  }

  if (catalog.agents && catalog.agents.length > 0) {
    const nextBySlug = new Map<string, AgentCatalogEntry>()
    const nextAliases = new Map<string, string>()
    for (const entry of catalog.agents) {
      nextBySlug.set(entry.slug, entry)
      nextAliases.set(entry.slug, entry.slug)
      for (const alias of entry.aliases) {
        nextAliases.set(alias.toLowerCase(), entry.slug)
      }
    }
    agentBySlug = nextBySlug
    agentAliasMap = nextAliases
  }
}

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
  return harnessAliasMap.get(cleaned) ?? cleaned
}

/** Format a canonical harness slug into its human-readable label using the DB-seeded catalog. */
export function formatHarnessLabel(slug: string): string {
  if (slug === 'unrecorded') return 'Unrecorded'
  const canonical = normalizeHarnessName(slug)
  const entry = canonical ? harnessBySlug.get(canonical) : undefined
  if (entry) return entry.displayName
  return titleCaseSlug(slug)
}

/** Return the pinned categorical color for a DB-seeded harness slug, or `null` if unpinned. */
export function pinnedHarnessColor(slug: string): string | null {
  const canonical = normalizeHarnessName(slug)
  if (!canonical) return null
  return harnessBySlug.get(canonical)?.color ?? null
}

/** Return display metadata (label, color, iconUrl) for a harness slug from the DB catalog. */
export function resolveHarnessMeta(slug: string): CatalogBadgeMeta {
  const canonical = normalizeHarnessName(slug) ?? slug
  const entry = harnessBySlug.get(canonical)
  return {
    slug: canonical,
    label: entry?.displayName ?? formatHarnessLabel(slug),
    color: entry?.color ?? null,
    iconUrl: entry?.iconUrl ?? null,
  }
}

/** Return display metadata (label, color, iconUrl) for an agent/bot principal slug from the DB catalog. */
export function resolveAgentMeta(slug: string): CatalogBadgeMeta {
  const cleaned = slug.trim().toLowerCase()
  const canonical = agentAliasMap.get(cleaned) ?? cleaned
  const entry = agentBySlug.get(canonical)
  return {
    slug: canonical,
    label: entry?.displayName ?? titleCaseSlug(slug),
    color: entry?.color ?? null,
    iconUrl: entry?.iconUrl ?? null,
  }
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
  const slugged = /\s/.test(stripped)
    ? stripped
        .toLowerCase()
        .replace(/[^a-z0-9.]+/g, '-')
        .replace(/^-+|-+$/g, '')
    : stripped
  return slugged
    .replace(/-20\d{6}$/, '')
    .replace(/^(claude-(?:opus|sonnet|haiku)-\d+)-(\d+)$/i, '$1.$2')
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
function titleCaseSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ')
}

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
