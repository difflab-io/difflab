import { parseMiseTools, serializeMiseTools, validateMiseToolsToml } from 'utils/misex'
import { defineViewModel } from 'utils/view-model'
import type { ApiSandboxPolicy } from '$lib/server/api/dtos/sandboxes.js'

// Types -----------------------------------------------------------------------
/** Editable form state backing `WorkstationConfigCard`. */
export type SandboxPolicyFormState = {
  toolsBody: string
  defaultRemoteHarness: string
  localInterruptionPolicy: 'mark-interrupted' | 'failover-remote'
  presenceLeaseSeconds: number
  localJobLeaseMinutes: number
  remoteJobLeaseMinutes: number
}

/** Validated `PUT /api/sandboxes/policy/:orgSlug` request payload derived from form state. */
export type SandboxPolicyUpdatePayload = {
  readonly miseToml: string
  readonly harnessConfigJson: string
  readonly presenceLeaseMs: number
  readonly localJobLeaseMs: number
  readonly remoteJobLeaseMs: number
  readonly localInterruptionPolicy: 'mark-interrupted' | 'failover-remote'
}

// API -------------------------------------------------------------------------
/** Pure view-model projection and serializer for organization sandbox policies. */
export const sandboxPolicyViewModel = defineViewModel<
  ApiSandboxPolicy | null,
  SandboxPolicyFormState,
  void,
  {
    validateTools(toolsBody: string): ReturnType<typeof validateMiseToolsToml>
    toUpdatePayload(
      form: SandboxPolicyFormState,
      tools: ReadonlyArray<{ readonly name: string; readonly version: string }>,
    ): SandboxPolicyUpdatePayload
  }
>({
  from(policy) {
    const parsed = policy?.miseToml ? parseMiseTools(policy.miseToml) : []
    const toolsBody =
      parsed.length > 0
        ? serializeMiseTools(parsed)
            .replace(/^\[tools\]\r?\n?/, '')
            .trimEnd()
        : ''
    let defaultRemoteHarness = 'auto'
    if (policy?.harnessConfigJson) {
      try {
        const parsedHarness = JSON.parse(policy.harnessConfigJson) as { default?: string }
        defaultRemoteHarness = parsedHarness.default || 'auto'
      } catch {
        defaultRemoteHarness = 'auto'
      }
    }
    return {
      toolsBody,
      defaultRemoteHarness,
      localInterruptionPolicy: policy?.localInterruptionPolicy ?? 'mark-interrupted',
      presenceLeaseSeconds: Math.max(5, Math.round((policy?.presenceLeaseMs ?? 60_000) / 1000)),
      localJobLeaseMinutes: Math.max(1, Math.round((policy?.localJobLeaseMs ?? 300_000) / 60_000)),
      remoteJobLeaseMinutes: Math.max(
        1,
        Math.round((policy?.remoteJobLeaseMs ?? 120_000) / 60_000),
      ),
    }
  },
  methods: {
    validateTools(toolsBody) {
      return validateMiseToolsToml(`[tools]\n${toolsBody}`)
    },
    toUpdatePayload(form, tools) {
      return {
        miseToml: serializeMiseTools(tools),
        harnessConfigJson: JSON.stringify({ default: form.defaultRemoteHarness }),
        presenceLeaseMs: form.presenceLeaseSeconds * 1000,
        localJobLeaseMs: form.localJobLeaseMinutes * 60_000,
        remoteJobLeaseMs: form.remoteJobLeaseMinutes * 60_000,
        localInterruptionPolicy: form.localInterruptionPolicy,
      }
    },
  },
})
