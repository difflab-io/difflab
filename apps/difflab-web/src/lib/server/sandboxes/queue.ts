import type {
  ClaimedFlowDispatchJob,
  ClaimNextFlowDispatchJobInput,
  DifflabDb,
  DispatchAssignedTarget,
  EnqueueFlowDispatchJobInput,
  ExpiredLeaseOutcome,
  FlowDispatchJob,
  MarkJobCompletedInput,
  MarkJobFailedInput,
  MarkJobStartedInput,
  RenewJobLeaseInput,
} from 'difflab-db'

// Types -----------------------------------------------------------------------
/** Pluggable flow dispatch queue contract (default `DbDispatchQueueProvider`; extensible in DIFF-374). */
export interface DispatchQueueProvider {
  readonly kind: 'db'
  enqueue(input: EnqueueFlowDispatchJobInput): Promise<FlowDispatchJob>
  claimNext(input: ClaimNextFlowDispatchJobInput): Promise<ClaimedFlowDispatchJob | null>
  renewLease(input: RenewJobLeaseInput): Promise<{ leaseExpiresAt: string } | null>
  markStarted(input: MarkJobStartedInput): Promise<FlowDispatchJob | null>
  markCompleted(input: MarkJobCompletedInput): Promise<FlowDispatchJob | null>
  markFailed(input: MarkJobFailedInput): Promise<FlowDispatchJob | null>
  retryJob(
    jobId: string,
    organizationId: string,
    options?: { assignedTarget?: DispatchAssignedTarget; nowIso?: string },
  ): Promise<FlowDispatchJob | null>
  sweepExpiredLeases(
    nowIso?: string,
    options?: { organizationId?: string },
  ): Promise<ExpiredLeaseOutcome[]>
}

// API -------------------------------------------------------------------------
/** Default database-backed `DispatchQueueProvider` operating identically on SQLite and PostgreSQL. */
export class DbDispatchQueueProvider implements DispatchQueueProvider {
  readonly kind = 'db' as const
  private readonly db: DifflabDb

  constructor(db: DifflabDb) {
    this.db = db
  }

  enqueue(input: EnqueueFlowDispatchJobInput): Promise<FlowDispatchJob> {
    return this.db.sandboxRunners.enqueueJob(input)
  }

  claimNext(input: ClaimNextFlowDispatchJobInput): Promise<ClaimedFlowDispatchJob | null> {
    return this.db.sandboxRunners.claimNextJob(input)
  }

  renewLease(input: RenewJobLeaseInput): Promise<{ leaseExpiresAt: string } | null> {
    return this.db.sandboxRunners.renewJobLease(input)
  }

  markStarted(input: MarkJobStartedInput): Promise<FlowDispatchJob | null> {
    return this.db.sandboxRunners.markJobStarted(input)
  }

  markCompleted(input: MarkJobCompletedInput): Promise<FlowDispatchJob | null> {
    return this.db.sandboxRunners.markJobCompleted(input)
  }

  markFailed(input: MarkJobFailedInput): Promise<FlowDispatchJob | null> {
    return this.db.sandboxRunners.markJobFailed(input)
  }

  retryJob(
    jobId: string,
    organizationId: string,
    options?: { assignedTarget?: DispatchAssignedTarget; nowIso?: string },
  ): Promise<FlowDispatchJob | null> {
    return this.db.sandboxRunners.retryJob(jobId, organizationId, options)
  }

  sweepExpiredLeases(
    nowIso?: string,
    options?: { organizationId?: string },
  ): Promise<ExpiredLeaseOutcome[]> {
    return this.db.sandboxRunners.sweepExpiredLeases(nowIso, options)
  }
}
