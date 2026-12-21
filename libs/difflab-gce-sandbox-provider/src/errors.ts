// Types -----------------------------------------------------------------------
/** Base exception class for `difflab-gce-sandbox-provider`. */
export class DifflabGceSandboxProviderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DifflabGceSandboxProviderError'
  }
}

/** Error thrown when required GCE provider configuration (`GCP_PROJECT`, `GCP_ZONE`, etc.) is missing or invalid. */
export class GceProviderConfigError extends DifflabGceSandboxProviderError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'GceProviderConfigError'
  }
}

/** Error thrown when a GCE Compute Engine REST API call fails. */
export class GceComputeApiError extends DifflabGceSandboxProviderError {
  readonly statusCode: number

  constructor(message: string, statusCode: number, options?: ErrorOptions) {
    super(message, options)
    this.name = 'GceComputeApiError'
    this.statusCode = statusCode
  }
}
