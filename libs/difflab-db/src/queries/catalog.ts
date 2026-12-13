import type { Kysely } from 'kysely'
import {
  parseCatalogAliases,
  type AgentCatalogEntry,
  type AgentCatalogRow,
  type HarnessCatalogEntry,
  type HarnessCatalogRow,
  type MetricsCatalogSnapshot,
  type ModelPricingCatalogEntry,
  type ModelPricingCatalogRow,
} from '../schema/catalog.js'
import type { DifflabDatabase } from '../schema/index.js'

// API -------------------------------------------------------------------------
/** Create DB-backed catalog query and upsert helpers for agents, harnesses, and model pricing. */
export function createCatalogQueries(db: Kysely<DifflabDatabase>) {
  return {
    /** Return all seeded/synced agent catalog entries sorted by slug. */
    async listAgents(): Promise<AgentCatalogEntry[]> {
      const rows = await db.selectFrom('agent_catalog').selectAll().orderBy('slug', 'asc').execute()
      return rows.map(toAgentEntry)
    },

    /** Return all seeded/synced harness catalog entries sorted by slug. */
    async listHarnesses(): Promise<HarnessCatalogEntry[]> {
      const rows = await db
        .selectFrom('harness_catalog')
        .selectAll()
        .orderBy('slug', 'asc')
        .execute()
      return rows.map(toHarnessEntry)
    },

    /** Return all seeded/synced model pricing entries ordered by ascending match priority. */
    async listModelPricing(): Promise<ModelPricingCatalogEntry[]> {
      const rows = await db
        .selectFrom('model_pricing_catalog')
        .selectAll()
        .orderBy('priority', 'asc')
        .orderBy('family', 'asc')
        .execute()
      return rows.map(toModelPricingEntry)
    },

    /** Fetch agents, harnesses, and model pricing in one parallel snapshot. */
    async getSnapshot(): Promise<MetricsCatalogSnapshot> {
      const [agents, harnesses, modelPricing] = await Promise.all([
        this.listAgents(),
        this.listHarnesses(),
        this.listModelPricing(),
      ])
      return { agents, harnesses, modelPricing }
    },

    /** Upsert agent catalog entries (for future SaaS catalog sync or org overrides). */
    async upsertAgents(entries: readonly AgentCatalogEntry[]): Promise<void> {
      const now = new Date().toISOString()
      for (const entry of entries) {
        const row: AgentCatalogRow = {
          slug: entry.slug,
          displayName: entry.displayName,
          kind: entry.kind,
          aliasesJson: JSON.stringify(entry.aliases),
          color: entry.color,
          iconUrl: entry.iconUrl,
          updatedAt: now,
        }
        await db
          .insertInto('agent_catalog')
          .values(row)
          .onConflict((oc) =>
            oc.column('slug').doUpdateSet({
              displayName: row.displayName,
              kind: row.kind,
              aliasesJson: row.aliasesJson,
              color: row.color,
              iconUrl: row.iconUrl,
              updatedAt: row.updatedAt,
            }),
          )
          .execute()
      }
    },

    /** Upsert harness catalog entries (for future SaaS catalog sync). */
    async upsertHarnesses(entries: readonly HarnessCatalogEntry[]): Promise<void> {
      const now = new Date().toISOString()
      for (const entry of entries) {
        const row: HarnessCatalogRow = {
          slug: entry.slug,
          displayName: entry.displayName,
          aliasesJson: JSON.stringify(entry.aliases),
          color: entry.color,
          iconUrl: entry.iconUrl,
          updatedAt: now,
        }
        await db
          .insertInto('harness_catalog')
          .values(row)
          .onConflict((oc) =>
            oc.column('slug').doUpdateSet({
              displayName: row.displayName,
              aliasesJson: row.aliasesJson,
              color: row.color,
              iconUrl: row.iconUrl,
              updatedAt: row.updatedAt,
            }),
          )
          .execute()
      }
    },

    /** Upsert model pricing catalog entries (for future SaaS pricing sync). */
    async upsertModelPricing(entries: readonly ModelPricingCatalogEntry[]): Promise<void> {
      const now = new Date().toISOString()
      for (const entry of entries) {
        const row: ModelPricingCatalogRow = {
          family: entry.family,
          provider: entry.provider,
          matchPattern: entry.matchPattern,
          priority: entry.priority,
          inputUsdPerMillion: entry.inputUsdPerMillion,
          cachedInputUsdPerMillion: entry.cachedInputUsdPerMillion,
          outputUsdPerMillion: entry.outputUsdPerMillion,
          iconUrl: entry.iconUrl,
          updatedAt: now,
        }
        await db
          .insertInto('model_pricing_catalog')
          .values(row)
          .onConflict((oc) =>
            oc.column('family').doUpdateSet({
              provider: row.provider,
              matchPattern: row.matchPattern,
              priority: row.priority,
              inputUsdPerMillion: row.inputUsdPerMillion,
              cachedInputUsdPerMillion: row.cachedInputUsdPerMillion,
              outputUsdPerMillion: row.outputUsdPerMillion,
              iconUrl: row.iconUrl,
              updatedAt: row.updatedAt,
            }),
          )
          .execute()
      }
    },
  }
}

// Helpers ---------------------------------------------------------------------
function toAgentEntry(row: AgentCatalogRow): AgentCatalogEntry {
  return {
    slug: row.slug,
    displayName: row.displayName,
    kind: row.kind,
    aliases: parseCatalogAliases(row.aliasesJson),
    color: row.color,
    iconUrl: row.iconUrl ?? null,
  }
}

function toHarnessEntry(row: HarnessCatalogRow): HarnessCatalogEntry {
  return {
    slug: row.slug,
    displayName: row.displayName,
    aliases: parseCatalogAliases(row.aliasesJson),
    color: row.color,
    iconUrl: row.iconUrl ?? null,
  }
}

function toModelPricingEntry(row: ModelPricingCatalogRow): ModelPricingCatalogEntry {
  return {
    family: row.family,
    provider: row.provider,
    matchPattern: row.matchPattern,
    priority: row.priority,
    inputUsdPerMillion: row.inputUsdPerMillion,
    cachedInputUsdPerMillion: row.cachedInputUsdPerMillion,
    outputUsdPerMillion: row.outputUsdPerMillion,
    iconUrl: row.iconUrl ?? null,
  }
}
