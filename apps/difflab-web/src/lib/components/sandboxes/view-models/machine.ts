import { defineViewModel } from 'utils/view-model'
import type { ApiFlowDispatchJob } from '$lib/server/api/dtos/flows.js'
import type { ApiActiveMachine } from '$lib/server/api/dtos/sandboxes.js'

// Types -----------------------------------------------------------------------
/** Semantic badge tone for a workstation, sandbox, or queued job status. */
export type MachineStatusTone = 'online' | 'warn' | 'muted'

/** Presentation view model for a flow currently executing on a machine. */
export type RunningFlowViewModel = {
  readonly id: string
  readonly flowName: string
  readonly status: string
  readonly executorLabel: 'bot' | 'human'
  readonly externalAuthorRef: string | null
  readonly workspaceKey: string
  readonly repoSlug: string | null
  readonly harnessKind: string | null
  readonly muxWindow: string | null
  readonly conversationId: string | null
  readonly attachCommand: string
}

/** Presentation view model for a workstation or remote sandbox card row. */
export type ActiveMachineViewModel = {
  readonly id: string
  readonly kind: 'workstation' | 'sandbox'
  readonly displayName: string
  readonly ownerLabel: string | null
  readonly status: string
  readonly statusTone: MachineStatusTone
  readonly capacityLabel: string
  readonly runnerId: string | null
  readonly environment: 'local' | 'remote'
  readonly runtimeKind: string | null
  readonly providerKind: string | null
  readonly muxBackend: string | null
  readonly defaultHarness: string | null
  readonly canDismiss: boolean
  readonly runningFlows: RunningFlowViewModel[]
}

/** Presentation view model for a queued or interrupted unassigned flow job. */
export type UnassignedJobViewModel = {
  readonly id: string
  readonly flowName: string
  readonly status: string
  readonly statusTone: MachineStatusTone
  readonly executorLabel: 'bot' | 'human'
  readonly externalAuthorRef: string | null
  readonly workspaceKey: string
  readonly assignedTarget: 'local' | 'remote'
  readonly errorMessage: string | null
  readonly canRetry: boolean
}

// API -------------------------------------------------------------------------
/** Pure view-model projection for developer workstations and remote sandboxes. */
export const activeMachineViewModel = defineViewModel<ApiActiveMachine, ActiveMachineViewModel>({
  from(machine) {
    return {
      id: machine.id,
      kind: machine.kind,
      displayName: machine.displayName,
      ownerLabel: machine.ownerLabel,
      status: machine.status,
      statusTone: resolveMachineTone(machine.kind, machine.status),
      capacityLabel: `${machine.activeJobs}/${machine.maxConcurrency}`,
      runnerId: machine.runnerId,
      environment: machine.environment ?? (machine.kind === 'workstation' ? 'local' : 'remote'),
      runtimeKind:
        machine.runtimeKind ?? (machine.providerKind === 'local' ? 'host' : machine.providerKind),
      providerKind: machine.providerKind,
      muxBackend: machine.muxBackend,
      defaultHarness: machine.defaultHarness,
      canDismiss:
        machine.kind === 'workstation' &&
        Boolean(machine.runnerId) &&
        machine.status === 'offline' &&
        machine.activeJobs === 0,
      runningFlows: machine.runningFlows.map(toRunningFlowViewModel),
    }
  },
})

/** Pure view-model projection for queued and interrupted unassigned flows. */
export const unassignedJobViewModel = defineViewModel<ApiFlowDispatchJob, UnassignedJobViewModel>({
  from(job) {
    return {
      id: job.id,
      flowName: job.flowName,
      status: job.status,
      statusTone: job.status === 'interrupted' ? 'warn' : 'muted',
      executorLabel: job.executorType === 'bot' ? 'bot' : 'human',
      externalAuthorRef: job.externalAuthorRef,
      workspaceKey: job.workspaceKey,
      assignedTarget: job.assignedTarget,
      errorMessage: job.errorMessage,
      canRetry: job.status === 'interrupted' || job.status === 'failed',
    }
  },
})

// Helpers ---------------------------------------------------------------------
function resolveMachineTone(kind: 'workstation' | 'sandbox', status: string): MachineStatusTone {
  if (kind === 'workstation') {
    if (status === 'online') return 'online'
    if (status === 'draining') return 'warn'
    return 'muted'
  }
  if (status === 'ready' || status === 'online') return 'online'
  if (status === 'bootstrapping' || status === 'provisioning') return 'warn'
  return 'muted'
}

function toRunningFlowViewModel(flow: ApiFlowDispatchJob): RunningFlowViewModel {
  return {
    id: flow.id,
    flowName: flow.flowName,
    status: flow.status,
    executorLabel: flow.executorType === 'bot' ? 'bot' : 'human',
    externalAuthorRef: flow.externalAuthorRef,
    workspaceKey: flow.workspaceKey,
    repoSlug: flow.repoSlug,
    harnessKind: flow.harnessKind,
    muxWindow: flow.muxWindow,
    conversationId: flow.conversationId,
    attachCommand: `difflab sandbox attach ${flow.id}`,
  }
}
