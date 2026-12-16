import type { Kysely } from 'kysely'
import {
  AgentCatalogModel,
  HarnessCatalogModel,
  ModelPricingCatalogModel,
  type AgentCatalogEntry,
  type HarnessCatalogEntry,
  type MetricsCatalogSnapshot,
  type ModelPricingCatalogEntry,
  type ModelPricingRate,
} from '../schema/catalog.js'
import type { DifflabDatabase } from '../schema/index.js'

// API -------------------------------------------------------------------------
/** Create DB-backed catalog query and upsert helpers for agents, harnesses, and model pricing. */
export function createCatalogQueries(db: Kysely<DifflabDatabase>) {
  return {
    /** Return all seeded/synced agent catalog entries sorted by slug. */
    async listAgents(): Promise<AgentCatalogEntry[]> {
      const rows = await db.selectFrom('agent_catalog').selectAll().orderBy('slug', 'asc').execute()
      return rows.map((row) => AgentCatalogModel.toEntry(row))
    },

    /** Return all seeded/synced harness catalog entries sorted by slug. */
    async listHarnesses(): Promise<HarnessCatalogEntry[]> {
      const rows = await db
        .selectFrom('harness_catalog')
        .selectAll()
        .orderBy('slug', 'asc')
        .execute()
      return rows.map((row) => HarnessCatalogModel.toEntry(row))
    },

    /** Return all seeded/synced model pricing entries ordered by ascending match priority. */
    async listModelPricing(): Promise<ModelPricingCatalogEntry[]> {
      const rows = await db
        .selectFrom('model_pricing_catalog')
        .selectAll()
        .orderBy('priority', 'asc')
        .orderBy('family', 'asc')
        .execute()
      return rows.map((row) => ModelPricingCatalogModel.toEntry(row))
    },

    /** Resolve published per-1M-token USD pricing for a model string directly from the DB catalog. */
    async resolveModelPricing(model: string | null | undefined): Promise<ModelPricingRate | null> {
      const entries = await this.listModelPricing()
      return ModelPricingCatalogModel.resolveRate(model, entries)
    },

    /** Estimate token spend in integer USD micros using the current DB `model_pricing_catalog`. */
    async estimateModelCostUsdMicros(input: {
      model: string | null | undefined
      tokensInput: number
      tokensOutput: number
      tokensCached?: number
    }): Promise<number | null> {
      const entries = await this.listModelPricing()
      return ModelPricingCatalogModel.estimateCostUsdMicros({ ...input, catalogEntries: entries })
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
        const row = AgentCatalogModel.toRow(entry, now)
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
        const row = HarnessCatalogModel.toRow(entry, now)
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
        const row = ModelPricingCatalogModel.toRow(entry, now)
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
