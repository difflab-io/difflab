// Types -----------------------------------------------------------------------
/** Base error class for `libs/sandbox` failures. */
export class SandboxError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxError'
  }
}

/** Error raised when a sandbox runtime driver (`docker`, `k8s-job`, `agent-sandbox`) fails to acquire, inspect, or release a sandbox. */
export class SandboxRuntimeError extends SandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxRuntimeError'
  }
}

/** Error raised when sandbox service or runner JWT / callback authentication fails. */
export class SandboxAuthError extends SandboxError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxAuthError'
  }
}
