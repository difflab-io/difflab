// Types -----------------------------------------------------------------------
/** Base exception class for all `difflab-sandbox` operations. */
export class DifflabSandboxError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DifflabSandboxError'
  }
}

/** Error thrown when a Kubernetes sandbox runtime driver fails to acquire, inspect, or release a sandbox. */
export class SandboxRuntimeError extends DifflabSandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxRuntimeError'
  }
}

/** Error thrown when runner JWT signing or verification fails. */
export class SandboxAuthError extends DifflabSandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxAuthError'
  }
}

/** Error thrown when a runner submits a stale or mismatched `lease_token` (`job.fenced`). */
export class SandboxLeaseConflictError extends DifflabSandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxLeaseConflictError'
  }
}

/** Error thrown when a terminal multiplexer adapter (`herdr` or `tmux`) fails to manage a session or window. */
export class SandboxMuxError extends DifflabSandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxMuxError'
  }
}

/** Error thrown when a coding harness adapter or orchestrator cannot execute or resolve a harness. */
export class SandboxHarnessError extends DifflabSandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxHarnessError'
  }
}

/** Error thrown when the outbound `SandboxRunnerDaemon` encounters a fatal configuration or lifecycle error. */
export class SandboxDaemonError extends DifflabSandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxDaemonError'
  }
}
