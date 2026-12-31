// Types -----------------------------------------------------------------------
/** Base exception class for all Difflab database errors. */
export class DifflabDbError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DifflabDbError'
  }
}

/** Error thrown when domain input validation fails. */
export class WorkspaceValidationError extends DifflabDbError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorkspaceValidationError'
  }
}

/** Error thrown when a requested workspace does not exist in the active organization. */
export class WorkspaceNotFoundError extends DifflabDbError {
  constructor(key: string) {
    super(`Workspace not found: ${key}`)
    this.name = 'WorkspaceNotFoundError'
  }
}

/** Error thrown when a workspace key or Git remote URL conflicts with an existing record. */
export class WorkspaceConflictError extends DifflabDbError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorkspaceConflictError'
  }
}

/** Error thrown when a requested organization does not exist. */
export class OrganizationNotFoundError extends DifflabDbError {
  constructor(identifier: string) {
    super(`Organization not found: ${identifier}`)
    this.name = 'OrganizationNotFoundError'
  }
}

/** Error thrown when an organization handle or membership conflicts with an existing record. */
export class OrganizationConflictError extends DifflabDbError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'OrganizationConflictError'
  }
}

/** Error thrown when a requested team does not exist in the organization. */
export class TeamNotFoundError extends DifflabDbError {
  constructor(identifier: string) {
    super(`Team not found: ${identifier}`)
    this.name = 'TeamNotFoundError'
  }
}

/** Error thrown when a team slug conflicts with an existing team in the organization. */
export class TeamConflictError extends DifflabDbError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'TeamConflictError'
  }
}

/** Error thrown when a workspace transfer is forbidden by policy or role. */
export class WorkspaceTransferForbiddenError extends DifflabDbError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorkspaceTransferForbiddenError'
  }
}

/** Error thrown when an OIDC identity with an unverified email attempts to auto-link to an existing user. */
export class OidcUnverifiedEmailLinkError extends DifflabDbError {
  constructor(
    message = 'Cannot link unverified OIDC email to an existing account; verify your email with your identity provider first',
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'OidcUnverifiedEmailLinkError'
  }
}

/** @deprecated Temporary alias for `WorkspaceValidationError` (removed in DIFF-333). */
export const ProjectValidationError = WorkspaceValidationError

/** @deprecated Temporary alias for `WorkspaceNotFoundError` (removed in DIFF-333). */
export const ProjectNotFoundError = WorkspaceNotFoundError

/** @deprecated Temporary alias for `WorkspaceConflictError` (removed in DIFF-333). */
export const ProjectConflictError = WorkspaceConflictError
