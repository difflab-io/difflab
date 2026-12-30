import {
  CallbackStatus,
  ExecutionEnvironment,
  JobKind,
  JobStatus,
  RunnerStatus,
  SandboxRuntimeKind,
  SandboxStatus,
  TargetEnvironment,
} from './gen/sandbox/v1/common_pb.js'
import type {
  ExecutionEnvironment as DomainEnvironment,
  SandboxJobKind as DomainJobKind,
  SandboxLifecycleStatus as DomainSandboxStatus,
  SandboxRuntimeKind as DomainRuntimeKind,
  TargetEnvironment as DomainTargetEnvironment,
} from './types.js'

// API -------------------------------------------------------------------------
export * from './gen/sandbox/v1/common_pb.js'
export * from './gen/sandbox/v1/execution_pb.js'
export * from './gen/sandbox/v1/runner_pb.js'
export * from './gen/sandbox/v1/sandbox_pb.js'

/** Convert domain `ExecutionEnvironment` to protobuf `ExecutionEnvironment`. */
export function toProtoEnvironment(
  value: DomainEnvironment | null | undefined,
): ExecutionEnvironment {
  if (value === 'local') return ExecutionEnvironment.LOCAL
  if (value === 'remote') return ExecutionEnvironment.REMOTE
  return ExecutionEnvironment.UNSPECIFIED
}

/** Convert protobuf `ExecutionEnvironment` to domain `'local' | 'remote' | null`. */
export function fromProtoEnvironment(value: ExecutionEnvironment): DomainEnvironment | null {
  if (value === ExecutionEnvironment.LOCAL) return 'local'
  if (value === ExecutionEnvironment.REMOTE) return 'remote'
  return null
}

/** Convert domain `SandboxRuntimeKind` to protobuf `SandboxRuntimeKind`. */
export function toProtoRuntimeKind(
  value: DomainRuntimeKind | null | undefined,
): SandboxRuntimeKind {
  switch (value) {
    case 'host':
      return SandboxRuntimeKind.HOST
    case 'docker':
      return SandboxRuntimeKind.DOCKER
    case 'k8s-job':
      return SandboxRuntimeKind.K8S_JOB
    case 'agent-sandbox':
      return SandboxRuntimeKind.AGENT_SANDBOX
    default:
      return SandboxRuntimeKind.UNSPECIFIED
  }
}

/** Convert protobuf `SandboxRuntimeKind` to domain `SandboxRuntimeKind | null`. */
export function fromProtoRuntimeKind(value: SandboxRuntimeKind): DomainRuntimeKind | null {
  switch (value) {
    case SandboxRuntimeKind.HOST:
      return 'host'
    case SandboxRuntimeKind.DOCKER:
      return 'docker'
    case SandboxRuntimeKind.K8S_JOB:
      return 'k8s-job'
    case SandboxRuntimeKind.AGENT_SANDBOX:
      return 'agent-sandbox'
    default:
      return null
  }
}

/** Convert domain `TargetEnvironment` to protobuf `TargetEnvironment`. */
export function toProtoTargetEnvironment(
  value: DomainTargetEnvironment | null | undefined,
): TargetEnvironment {
  if (value === 'local') return TargetEnvironment.LOCAL
  if (value === 'remote') return TargetEnvironment.REMOTE
  if (value === 'auto') return TargetEnvironment.AUTO
  return TargetEnvironment.UNSPECIFIED
}

/** Convert protobuf `TargetEnvironment` to domain `'auto' | 'local' | 'remote'`. */
export function fromProtoTargetEnvironment(value: TargetEnvironment): DomainTargetEnvironment {
  if (value === TargetEnvironment.LOCAL) return 'local'
  if (value === TargetEnvironment.REMOTE) return 'remote'
  return 'auto'
}

/** Convert domain `SandboxJobKind` to protobuf `JobKind`. */
export function toProtoJobKind(value: DomainJobKind | null | undefined): JobKind {
  if (value === 'ci_job') return JobKind.CI_JOB
  if (value === 'sandbox_flow') return JobKind.SANDBOX_FLOW
  return JobKind.UNSPECIFIED
}

/** Convert protobuf `JobKind` to domain `'sandbox_flow' | 'ci_job'`. */
export function fromProtoJobKind(value: JobKind): DomainJobKind {
  if (value === JobKind.CI_JOB) return 'ci_job'
  return 'sandbox_flow'
}

/** Convert domain job status string to protobuf `JobStatus`. */
export function toProtoJobStatus(
  value:
    | 'queued'
    | 'leased'
    | 'running'
    | 'completed'
    | 'failed'
    | 'canceled'
    | 'interrupted'
    | null
    | undefined,
): JobStatus {
  switch (value) {
    case 'queued':
      return JobStatus.QUEUED
    case 'leased':
      return JobStatus.LEASED
    case 'running':
      return JobStatus.RUNNING
    case 'completed':
      return JobStatus.COMPLETED
    case 'failed':
      return JobStatus.FAILED
    case 'canceled':
      return JobStatus.CANCELED
    case 'interrupted':
      return JobStatus.INTERRUPTED
    default:
      return JobStatus.UNSPECIFIED
  }
}

/** Convert protobuf `JobStatus` to domain status string. */
export function fromProtoJobStatus(
  value: JobStatus,
): 'queued' | 'leased' | 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted' {
  switch (value) {
    case JobStatus.LEASED:
      return 'leased'
    case JobStatus.RUNNING:
      return 'running'
    case JobStatus.COMPLETED:
      return 'completed'
    case JobStatus.FAILED:
      return 'failed'
    case JobStatus.CANCELED:
      return 'canceled'
    case JobStatus.INTERRUPTED:
      return 'interrupted'
    default:
      return 'queued'
  }
}

/** Convert domain sandbox status to protobuf `SandboxStatus`. */
export function toProtoSandboxStatus(value: DomainSandboxStatus | null | undefined): SandboxStatus {
  switch (value) {
    case 'provisioning':
      return SandboxStatus.PROVISIONING
    case 'ready':
      return SandboxStatus.READY
    case 'hibernated':
      return SandboxStatus.HIBERNATED
    case 'terminated':
      return SandboxStatus.TERMINATED
    default:
      return SandboxStatus.UNSPECIFIED
  }
}

/** Convert protobuf `SandboxStatus` to domain sandbox status. */
export function fromProtoSandboxStatus(value: SandboxStatus): DomainSandboxStatus {
  switch (value) {
    case SandboxStatus.READY:
      return 'ready'
    case SandboxStatus.HIBERNATED:
      return 'hibernated'
    case SandboxStatus.TERMINATED:
      return 'terminated'
    default:
      return 'provisioning'
  }
}

/** Convert domain runner status to protobuf `RunnerStatus`. */
export function toProtoRunnerStatus(
  value: 'online' | 'draining' | 'offline' | 'revoked' | null | undefined,
): RunnerStatus {
  switch (value) {
    case 'online':
      return RunnerStatus.ONLINE
    case 'draining':
      return RunnerStatus.DRAINING
    case 'offline':
      return RunnerStatus.OFFLINE
    case 'revoked':
      return RunnerStatus.REVOKED
    default:
      return RunnerStatus.UNSPECIFIED
  }
}

/** Convert protobuf `RunnerStatus` to domain runner status. */
export function fromProtoRunnerStatus(
  value: RunnerStatus,
): 'online' | 'draining' | 'offline' | 'revoked' {
  switch (value) {
    case RunnerStatus.ONLINE:
      return 'online'
    case RunnerStatus.DRAINING:
      return 'draining'
    case RunnerStatus.REVOKED:
      return 'revoked'
    default:
      return 'offline'
  }
}

/** Convert domain callback status to protobuf `CallbackStatus`. */
export function toProtoCallbackStatus(
  value: 'pending' | 'delivered' | 'failed' | null | undefined,
): CallbackStatus {
  switch (value) {
    case 'pending':
      return CallbackStatus.PENDING
    case 'delivered':
      return CallbackStatus.DELIVERED
    case 'failed':
      return CallbackStatus.FAILED
    default:
      return CallbackStatus.UNSPECIFIED
  }
}

/** Convert protobuf `CallbackStatus` to domain callback status. */
export function fromProtoCallbackStatus(value: CallbackStatus): 'pending' | 'delivered' | 'failed' {
  if (value === CallbackStatus.DELIVERED) return 'delivered'
  if (value === CallbackStatus.FAILED) return 'failed'
  return 'pending'
}
