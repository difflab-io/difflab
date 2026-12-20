import type { AgentCatalogEntry, HarnessCatalogEntry } from 'difflab-db/schema/catalog'
import { FlowRunModel, FlowRunModelUsageModel } from 'difflab-db/schema/metrics'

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
export function hydrateIdentityCatalog(
  catalog:
    | {
        agents?: readonly AgentCatalogEntry[]
        harnesses?: readonly HarnessCatalogEntry[]
      }
    | null
    | undefined,
): void {
  if (!catalog) return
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

/** Return a provider brand hex color for a model identifier, or `null` when unrecognized. */
export function resolveModelBrandColor(model: string): string | null {
  const lower = model.trim().toLowerCase()
  if (/claude|anthropic|sonnet|opus|haiku/.test(lower)) return '#D97757'
  if (/gpt|openai|^o[134](?:$|-)|codex/.test(lower)) return '#10A37F'
  if (/gemini|google|palm|gemma/.test(lower)) return '#4285F4'
  if (/deepseek/.test(lower)) return '#4D6BFE'
  if (/qwen|qwq/.test(lower)) return '#615CED'
  if (/grok|xai/.test(lower)) return '#FB923C'
  if (/llama|meta/.test(lower)) return '#0668E1'
  if (/mistral|mixtral|codestral/.test(lower)) return '#F97316'
  if (/kimi|moonshot/.test(lower)) return '#38BDF8'
  return null
}

/** Shorten and sanitize provider-prefixed model names via `FlowRunModelUsageModel.shortModelName`. */
export const shortModelName = FlowRunModelUsageModel.shortModelName

/** Extract the canonical harness slug from `metricsJson` or `attributionJson.contributors`. */
export function extractRunHarness(run: RunIdentitySource): string | null {
  return normalizeHarnessName(FlowRunModel.extractRawHarness(run))
}

/** Extract deduplicated normalized model names via `FlowRunModel.extractModels`. */
export const extractRunModels = FlowRunModel.extractModels

// Helpers ---------------------------------------------------------------------
function titleCaseSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ')
}
