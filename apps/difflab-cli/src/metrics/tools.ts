import { readRepoConfig, resolveDifflabPaths } from 'difflab-config'
import {
  DifflabDb,
  executionEnvironmentSchema,
  flowRunModelUsageInputSchema,
  humanContributionSchema,
  ownerTypeSchema,
} from 'difflab-db'
import { canonicalGitUrl, discoverGitRepository, repositorySlug } from 'utils/gitx'
import { absolutePath } from 'utils/zodx'
import { z } from 'zod'
import { defineTool } from '../tools.js'

// Constants -------------------------------------------------------------------
const flowEventInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('start'),
    cwd: absolutePath.describe('Absolute repository root for the active flow'),
    flowName: z.string().trim().min(1).describe('Flow name (e.g. autospec, autoreview, autoblame)'),
    flowRev: z
      .string()
      .min(1)
      .optional()
      .describe('Optional git SHA or content hash of flow definition'),
    branchName: z.string().min(1).optional().describe('Git branch name'),
    externalIssueRef: z.string().min(1).optional().describe('External issue key (e.g. DIFF-273)'),
    executionEnvironment: executionEnvironmentSchema.optional(),
    parentFlowRunId: z.string().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal('phase'),
    cwd: absolutePath.describe('Absolute repository root for the active flow'),
    flowRunId: z.string().min(1).describe('Flow run UUID returned by kind=start'),
    phaseName: z.string().trim().min(1).describe('Phase or step name'),
    phaseStatus: z.enum(['started', 'completed', 'blocked', 'failed']),
    currentStep: z.number().int().nonnegative().optional(),
    totalSteps: z.number().int().positive().optional(),
    metricsJson: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({
    kind: z.literal('finish'),
    cwd: absolutePath.describe('Absolute repository root for the active flow'),
    flowRunId: z.string().min(1).describe('Flow run UUID returned by kind=start'),
    status: z.enum(['succeeded', 'failed', 'cancelled']),
    externalPrRef: z.string().min(1).optional(),
    externalIssueRef: z.string().min(1).optional(),
    metricsJson: z.record(z.string(), z.unknown()).optional(),
    ownerType: ownerTypeSchema.optional(),
    ownerUserId: z.string().min(1).nullable().optional(),
    ownerTeamId: z.string().min(1).nullable().optional(),
    humanContribution: humanContributionSchema.optional(),
    attributionJson: z.record(z.string(), z.unknown()).optional(),
    modelUsage: z.array(flowRunModelUsageInputSchema).optional(),
  }),
])

const flowEventOutputSchema = z.object({
  result: z.object({
    flowRunId: z.string(),
    durationMs: z.number().optional(),
  }),
})

// API -------------------------------------------------------------------------
/** MCP tool definitions for unified `flow_event` lifecycle, phase, and metrics recording. */
export const metricsTools = [
  defineTool(
    'flow_event',
    {
      description:
        'Record flow lifecycle events (start, phase transitions with currentStep/totalSteps, and finish with attribution and metricsJson) into local.sqlite for difflab sync.',
      inputSchema: flowEventInputSchema,
      outputSchema: flowEventOutputSchema,
      annotations: { openWorldHint: false },
    },
    async (input) => {
      const paths = resolveDifflabPaths()
      const db = await DifflabDb.open({ mode: 'local', stateDir: paths.root })
      try {
        const store = db.sqliteMetrics
        if (!store) {
          throw new Error('Local SQLite metrics store is unavailable')
        }

        if (input.kind === 'start') {
          const { workspaceKey, repoSlug } = await resolveWorkspaceAndRepoForCwd(input.cwd)
          return await store.startFlowRun({
            workspaceKey,
            repoSlug,
            flowName: input.flowName,
            flowRev: input.flowRev ?? null,
            branchName: input.branchName ?? null,
            externalIssueRef: input.externalIssueRef ?? null,
            executionEnvironment: input.executionEnvironment ?? 'local',
            parentFlowRunId: input.parentFlowRunId ?? null,
          })
        }

        if (input.kind === 'phase') {
          const updated = await store.recordPhaseEvent({
            flowRunId: input.flowRunId,
            phaseName: input.phaseName,
            phaseStatus: input.phaseStatus,
            currentStep: input.currentStep,
            totalSteps: input.totalSteps,
            metricsJson: input.metricsJson,
          })
          if (!updated) {
            throw new Error(`Unknown flowRunId: ${input.flowRunId}`)
          }
          return { flowRunId: input.flowRunId }
        }

        const finished = await store.finishFlowRun({
          flowRunId: input.flowRunId,
          status: input.status,
          externalPrRef: input.externalPrRef ?? null,
          externalIssueRef: input.externalIssueRef ?? null,
          metricsJson: input.metricsJson,
          ownerType: input.ownerType,
          ownerUserId: input.ownerUserId,
          ownerTeamId: input.ownerTeamId,
          humanContribution: input.humanContribution ?? null,
          attributionJson: input.attributionJson ?? null,
          modelUsage: input.modelUsage,
        })
        if (!finished) {
          throw new Error(`Unknown flowRunId: ${input.flowRunId}`)
        }
        return finished
      } finally {
        await db.close()
      }
    },
    { toStructuredContent: (result) => ({ result }) },
  ),
]

// Helpers ---------------------------------------------------------------------
/**
 * Resolve the Difflab workspace key (from `.difflab` repo config) and canonical Git
 * repository slug (from `origin`) for a checkout directory. Fails open with nulls
 * when `cwd` is outside an initialized Difflab repository.
 */
async function resolveWorkspaceAndRepoForCwd(
  cwd: string,
): Promise<{ workspaceKey: string | null; repoSlug: string | null }> {
  let workspaceKey: string | null = null
  let repoSlug: string | null = null
  try {
    const repo = await discoverGitRepository(cwd)
    if (repo.originUrl) {
      repoSlug = repositorySlug(canonicalGitUrl(repo.originUrl))
    }
    const config = await readRepoConfig(repo.root)
    workspaceKey = config?.workspace?.id ?? null
  } catch {
    // Non-fatal: flows can still record without a linked repo config.
  }
  return { workspaceKey, repoSlug }
}
