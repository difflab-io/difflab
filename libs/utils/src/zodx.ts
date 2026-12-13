import { isAbsolute } from 'node:path'
import { z } from 'zod'

export { tryValidate, type ValidationResult } from './zodx-shared.js'

// API -------------------------------------------------------------------------
/** Zod schema requiring an absolute filesystem path. */
export const absolutePath = z.string().refine(isAbsolute, 'path must be absolute')

/** Zod schema requiring a non-empty relative filesystem path. */
export const relativePath = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0 && !isAbsolute(value), 'path must be relative')

/** Zod schema requiring a single non-empty filename without directory separators. */
export const fileName = z
  .string()
  .refine(
    (value) => value.trim().length > 0 && value !== '.' && value !== '..' && !/[/\\\0]/.test(value),
    'filename must be a single non-empty file name',
  )
