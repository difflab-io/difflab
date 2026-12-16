import {
  agentCatalogEntrySchema,
  executorTypeSchema,
  flowRunModelUsageInputSchema,
  flowRunModelUsageSchema,
  flowRunSchema,
  flowRunStatusSchema,
  harnessCatalogEntrySchema,
  humanContributionSchema,
  MetricsRollupModel,
  metricsCountersSchema,
  metricsGranularitySchema,
  ownerTypeSchema,
  type AgentCatalogEntry,
  type FlowRun,
  type HarnessCatalogEntry,
  type LaborSavedFormulaConfig,
  type MetricsQueryResult,
  type OwnerType,
} from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** One local `flow_runs` payload drained on `POST /api/workspaces/:key/sync/commit`. */
export const flowRunSyncInputSchema = z.object({
  id: z.string().min(1),
  executorType: executorTypeSchema.optional(),
  executorId: z.string().min(1).optional(),
  ownerType: ownerTypeSchema.optional(),
  ownerUserId: z.string().min(1).nullable().optional(),
  ownerTeamId: z.string().min(1).nullable().optional(),
  attributedUserId: z.string().min(1).nullable().optional(),
  externalAuthorRef: z.string().min(1).nullable().optional(),
  humanContribution: humanContributionSchema.nullable().optional(),
  attributionJson: z.record(z.string(), z.unknown()).nullable().optional(),
  parentFlowRunId: z.string().min(1).nullable().optional(),
  flowName: z.string().min(1),
  flowRev: z.string().min(1).nullable().optional(),
  status: flowRunStatusSchema,
  branchName: z.string().min(1).nullable().optional(),
  externalPrRef: z.string().min(1).nullable().optional(),
  externalIssueRef: z.string().min(1).nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  tokensInput: z.number().int().nonnegative().nullable().optional(),
  tokensOutput: z.number().int().nonnegative().nullable().optional(),
  tokensCached: z.number().int().nonnegative().nullable().optional(),
  costUsdMicros: z.number().int().nonnegative().nullable().optional(),
  modelUsage: z.array(flowRunModelUsageInputSchema).optional(),
  metricsJson: z.record(z.string(), z.unknown()).nullable().optional(),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1).nullable().optional(),
})

/** Query string schema for unified `GET /api/metrics`. */
export const metricsQueryParamsSchema = z.object({
  owner: z.string().min(1).optional(),
  organizationId: z.string().min(1).optional(),
  workspaceKey: z.string().min(1).optional(),
  repoFilter: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  mine: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .transform((v) => v === true || v === 'true' || v === '1')
    .optional(),
  ownerType: ownerTypeSchema.optional(),
  executorType: executorTypeSchema.optional(),
  flowName: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  granularity: metricsGranularitySchema.default('month'),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}/, 'from must be YYYY-MM-DD')
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}/, 'to must be YYYY-MM-DD')
    .optional(),
  format: z.enum(['json', 'csv']).default('json'),
  hourlyRateUsd: z.coerce.number().positive().optional(),
})

/** Response DTO for unified `GET /api/metrics` (`format=json`). */
export const metricsResponseSchema = z.object({
  granularity: metricsGranularitySchema,
  orgCreatedAt: z.string(),
  scope: z.object({
    organizationId: z.string(),
    workspaceKey: z.string().nullable(),
    repoFilter: z.string().nullable(),
    userId: z.string().nullable(),
    ownerType: ownerTypeSchema.nullable(),
    executorType: executorTypeSchema.nullable(),
    flowName: z.string().nullable(),
    harness: z.string().nullable(),
    model: z.string().nullable(),
  }),
  availableHarnesses: z.array(z.string()),
  availableModels: z.array(z.string()),
  catalog: z.object({
    agents: z.array(agentCatalogEntrySchema),
    harnesses: z.array(harnessCatalogEntrySchema),
  }),
  totals: metricsCountersSchema,
  buckets: z.array(
    z.object({
      bucketStart: z.string(),
      counters: metricsCountersSchema,
    }),
  ),
  byFlow: z.array(
    z.object({
      flowName: z.string(),
      counters: metricsCountersSchema,
    }),
  ),
  recentRuns: z.array(flowRunSchema),
  modelUsage: z.array(flowRunModelUsageSchema),
  laborSaved: z.object({
    hours: z.number(),
    usd: z.number(),
    formula: z.object({
      hourlyRateUsd: z.number(),
      flowMinutes: z.record(z.string(), z.number()),
      minutesPer100Loc: z.number(),
    }),
  }),
  defectRate: z.number(),
  autorunRate: z.number(),
  avgReviewCycles: z.number(),
})

/** Request DTO for `PATCH /api/metrics/:flowRunId` (admin attribution override or defect dismissal). */
export const patchMetricsAttributionRequestSchema = z.object({
  owner: z.string().min(1).optional(),
  organizationId: z.string().min(1).optional(),
  ownerType: ownerTypeSchema.optional(),
  ownerUserId: z.string().min(1).nullable().optional(),
  ownerTeamId: z.string().min(1).nullable().optional(),
  attributedUserId: z.string().min(1).nullable().optional(),
  humanContribution: humanContributionSchema.nullable().optional(),
  dismissedDefect: z.boolean().optional(),
  reason: z.string().trim().min(1, 'Override reason is required'),
})

/** Response DTO for `PATCH /api/metrics/:flowRunId`. */
export const patchMetricsAttributionResponseSchema = z.object({
  flowRun: flowRunSchema,
})

// Types -----------------------------------------------------------------------
export type FlowRunSyncInput = z.infer<typeof flowRunSyncInputSchema>
export type MetricsQueryParams = z.infer<typeof metricsQueryParamsSchema>
export type MetricsResponseDto = z.infer<typeof metricsResponseSchema>
export type PatchMetricsAttributionRequest = z.infer<typeof patchMetricsAttributionRequestSchema>
export type PatchMetricsAttributionResponse = z.infer<typeof patchMetricsAttributionResponseSchema>

/** Domain input mapped into `MetricsResponseDto` via `metricsResponseDTO.toDTO`. */
export type MetricsResponseDomainInput = {
  readonly result: MetricsQueryResult
  readonly scope: {
    organizationId: string
    workspaceKey: string | null
    repoFilter: string | null
    userId: string | null
    ownerType: OwnerType | null
    executorType: 'human' | 'bot' | null
    flowName: string | null
    harness: string | null
    model: string | null
  }
  readonly availableHarnesses: string[]
  readonly availableModels: string[]
  readonly catalog: {
    agents: AgentCatalogEntry[]
    harnesses: HarnessCatalogEntry[]
  }
  readonly orgCreatedAt: string
  readonly formula: LaborSavedFormulaConfig
}

// API -------------------------------------------------------------------------
/** Contract mapper projecting a scoped `MetricsQueryResult` + formula into `MetricsResponseDto`. */
export const metricsResponseDTO = defineDTO<
  MetricsResponseDomainInput,
  typeof metricsResponseSchema
>({
  schema: metricsResponseSchema,
  toDTO(input): MetricsResponseDto {
    const { result, scope, availableHarnesses, availableModels, catalog, orgCreatedAt, formula } =
      input
    const laborSaved = MetricsRollupModel.computeLaborSaved(result.totals, result.byFlow, formula)
    const defectRate =
      result.totals.prsMerged > 0
        ? Math.min(1, result.totals.defectsCaused / result.totals.prsMerged)
        : 0
    const autorunRate =
      result.totals.prsMerged > 0 ? result.totals.prsAutorun / result.totals.prsMerged : 0
    const avgReviewCycles =
      result.totals.reviewCyclesCount > 0
        ? result.totals.reviewCyclesSum / result.totals.reviewCyclesCount
        : 0

    return {
      ...result,
      scope,
      availableHarnesses,
      availableModels,
      catalog,
      orgCreatedAt,
      laborSaved,
      defectRate,
      autorunRate,
      avgReviewCycles,
    }
  },
})

/** Contract mapper wrapping an updated `FlowRun` for `PATCH /api/metrics/:flowRunId`. */
export const patchMetricsAttributionResponseDTO = defineDTO<
  FlowRun,
  typeof patchMetricsAttributionResponseSchema
>({
  schema: patchMetricsAttributionResponseSchema,
  toDTO: (flowRun) => ({ flowRun }),
})
