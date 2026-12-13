import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Immutable principal kind indicating whether a human user or bot executed an action. */
export const executorTypeSchema = z.enum(['human', 'bot'])

/** Flow owner kind determined by attribution (`user` for human-steered work, `team` for autonomous flows). */
export const ownerTypeSchema = z.enum(['user', 'team'])

/** Kind of non-human principal registered in `bot_principals`. */
export const botPrincipalKindSchema = z.enum(['system_bot', 'managed_agent', 'custom_agent'])

/** Canonical catalog of known managed agents / bot executors. */
export const KNOWN_AGENTS = [
  {
    slug: 'difflab-io',
    displayName: 'Difflab Bot',
    kind: 'system_bot',
    aliases: ['difflab-bot', 'diffbot', 'difflab'],
  },
  {
    slug: 'grok-build',
    displayName: 'Grok Build',
    kind: 'managed_agent',
    aliases: ['grokbuild', 'grok'],
  },
  {
    slug: 'claude-code',
    displayName: 'Claude Code',
    kind: 'managed_agent',
    aliases: ['claude', 'claude-remote'],
  },
  {
    slug: 'antigravity',
    displayName: 'Antigravity',
    kind: 'managed_agent',
    aliases: ['agy', 'jules'],
  },
  {
    slug: 'codex',
    displayName: 'Codex',
    kind: 'managed_agent',
    aliases: ['openai-codex', 'codex-cloud', 'gpt'],
  },
  {
    slug: 'cursor',
    displayName: 'Cursor',
    kind: 'managed_agent',
    aliases: ['cursor-remote', 'cursor-agent'],
  },
  {
    slug: 'copilot',
    displayName: 'Copilot',
    kind: 'managed_agent',
    aliases: ['github-copilot', 'copilot-workspace'],
  },
  { slug: 'devin', displayName: 'Devin', kind: 'managed_agent', aliases: [] },
] as const

/** Canonical catalog of known coding agent harnesses. */
export const KNOWN_HARNESSES = [
  {
    slug: 'agy',
    displayName: 'Antigravity (Agy)',
    aliases: ['antigravity', 'antigravity-cli', 'agy-cli', 'jules'],
  },
  {
    slug: 'claude-code',
    displayName: 'Claude Code',
    aliases: ['claude', 'claude_code', 'claude-remote', 'claudecode'],
  },
  { slug: 'codex', displayName: 'Codex', aliases: ['openai-codex', 'codex-cli', 'gpt'] },
  {
    slug: 'cursor',
    displayName: 'Cursor',
    aliases: ['cursor-agent', 'cursor-remote', 'cursor-cli'],
  },
  { slug: 'opencode', displayName: 'OpenCode', aliases: ['open-code'] },
  { slug: 'pi', displayName: 'Pi', aliases: ['diffpi', 'pi-coding-agent'] },
  { slug: 'gemini-cli', displayName: 'Gemini CLI', aliases: ['gemini', 'gemini_cli'] },
  { slug: 'grok-build', displayName: 'Grok Build', aliases: ['grokbuild', 'grok'] },
  {
    slug: 'copilot',
    displayName: 'Copilot',
    aliases: ['github-copilot', 'copilot-cli', 'copilot-workspace'],
  },
  { slug: 'aider', displayName: 'Aider', aliases: [] },
  { slug: 'windsurf', displayName: 'Windsurf', aliases: ['codeium'] },
  { slug: 'cline', displayName: 'Cline', aliases: [] },
  { slug: 'roo', displayName: 'Roo Code', aliases: ['roo-code', 'roocode'] },
  { slug: 'amp', displayName: 'Amp', aliases: ['ampcode'] },
  { slug: 'goose', displayName: 'Goose', aliases: [] },
] as const

/** Lifecycle status of a `bot_principals` record. */
export const botPrincipalStatusSchema = z.enum(['active', 'disabled'])

/** External forge or issue tracker provider supported for identity linking. */
export const externalIdentityProviderSchema = z.enum(['github', 'gitlab', 'linear', 'jira'])

/** Evidence-based human contribution band produced by `difflab-attribution`. */
export const humanContributionSchema = z.enum([
  'autonomous',
  'light_steering',
  'co_authored',
  'human_led',
])

/** Zod schema for `bot_principals` rows (mapped via Kysely `CamelCasePlugin`). */
export const botPrincipalSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  teamId: z.string().min(1).nullable().default(null),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Bot slug must be lowercase kebab-case'),
  displayName: z.string().trim().min(1),
  kind: botPrincipalKindSchema.default('system_bot'),
  status: botPrincipalStatusSchema.default('active'),
  createdAt: isoTimestampSchema,
})

/** Zod schema for `user_external_identities` rows (mapped via Kysely `CamelCasePlugin`). */
export const userExternalIdentitySchema = z.strictObject({
  id: z.string().min(1),
  userId: z.string().min(1),
  provider: externalIdentityProviderSchema,
  externalUserId: z.string().trim().min(1),
  externalHandle: z.string().trim().min(1),
  verifiedEmail: z.string().trim().toLowerCase().email().nullable().default(null),
  linkedAt: isoTimestampSchema,
})

/** Contributor share entry recorded inside `flow_runs.attribution_json`. */
export const attributionContributorSchema = z.strictObject({
  type: executorTypeSchema,
  userId: z.string().min(1).optional(),
  principalId: z.string().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  harness: z.string().trim().min(1).optional(),
  roles: z.array(z.string().min(1)).default([]),
  share: z.number().min(0).max(1),
})

/** Audit trail recorded when an org admin overrides flow attribution or dismisses a defect. */
export const attributionOverrideAuditSchema = z.strictObject({
  overriddenByUserId: z.string().min(1),
  overriddenAt: isoTimestampSchema,
  reason: z.string().trim().min(1),
  previousAttributedUserId: z.string().min(1).nullable().default(null),
  previousOwnerType: ownerTypeSchema.nullable().optional(),
  previousOwnerTeamId: z.string().min(1).nullable().optional(),
  previousHumanContribution: humanContributionSchema.nullable().default(null),
  dismissedDefect: z.boolean().optional(),
})

/** Parsed JSON payload stored in `flow_runs.attribution_json`. */
export const attributionPayloadSchema = z.strictObject({
  contributors: z.array(attributionContributorSchema).default([]),
  evidence: z.array(z.string().min(1)).default([]),
  override: attributionOverrideAuditSchema.optional(),
})

// Types -----------------------------------------------------------------------
/** Execution principal kind (`human` or `bot`). */
export type ExecutorType = z.infer<typeof executorTypeSchema>

/** Attribution owner kind (`user` for human-steered, `team` for autonomous). */
export type OwnerType = z.infer<typeof ownerTypeSchema>

/** Bot principal classification (`system_bot` or `custom_agent`). */
export type BotPrincipalKind = z.infer<typeof botPrincipalKindSchema>

/** Lifecycle status of a bot principal. */
export type BotPrincipalStatus = z.infer<typeof botPrincipalStatusSchema>

/** External provider supported for identity mapping. */
export type ExternalIdentityProvider = z.infer<typeof externalIdentityProviderSchema>

/** Evidence-based human contribution band. */
export type HumanContribution = z.infer<typeof humanContributionSchema>

/** Persisted `BotPrincipal` row model. */
export type BotPrincipal = z.infer<typeof botPrincipalSchema>

/** Persisted `UserExternalIdentity` row model. */
export type UserExternalIdentity = z.infer<typeof userExternalIdentitySchema>

/** Single contributor entry in `AttributionPayload`. */
export type AttributionContributor = z.infer<typeof attributionContributorSchema>

/** Admin override audit metadata preserved in `AttributionPayload`. */
export type AttributionOverrideAudit = z.infer<typeof attributionOverrideAuditSchema>

/** Structured attribution payload serialized in `flow_runs.attribution_json`. */
export type AttributionPayload = z.infer<typeof attributionPayloadSchema>

// API -------------------------------------------------------------------------
/** Model definition for `BotPrincipal` records. */
export const BotPrincipalModel = defineModel({ schema: botPrincipalSchema })

/** Model definition for `UserExternalIdentity` records. */
export const UserExternalIdentityModel = defineModel({ schema: userExternalIdentitySchema })

/** Safely parse a serialized `attribution_json` column into a validated `AttributionPayload`. */
export function parseAttributionPayload(raw: string | null | undefined): AttributionPayload | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    const result = attributionPayloadSchema.safeParse(parsed)
    return result.success ? result.data : null
  } catch {
    return null
  }
}
