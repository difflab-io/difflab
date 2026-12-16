// API -------------------------------------------------------------------------
/** Base error class for all `difflab-templates` failures. */
export class DifflabTemplateError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** Semantic error raised by `TemplateService` during template listing, inspection, or scaffolding. */
export class TemplateError extends DifflabTemplateError {}

/** Error raised when a requested template name does not exist in the catalog. */
export class UnknownTemplateError extends TemplateError {}

/** Error raised when reading or unpacking a bundled or installed template asset fails. */
export class TemplateSourceError extends TemplateError {}

/** Error raised when scaffolding refuses to overwrite an existing destination file. */
export class TemplateDestinationExistsError extends TemplateError {}
