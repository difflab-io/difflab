// Types -----------------------------------------------------------------------
/** Base error class for all `difflab-storage` exceptions. */
export class DifflabStorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DifflabStorageError'
  }
}

/** Error thrown when an object key segment, owner UUID, or relative artifact path is invalid. */
export class StorageKeyValidationError extends DifflabStorageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'StorageKeyValidationError'
  }
}
