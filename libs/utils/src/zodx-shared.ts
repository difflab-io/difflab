import type { z } from 'zod'

// Types -----------------------------------------------------------------------
/** Discriminated validation outcome returned by `tryValidate` and `Model.validate`. */
export type ValidationResult<T> =
  { ok: true; data: T } | { ok: false; error: string; cause: z.ZodError }

// API -------------------------------------------------------------------------
/** Validate `value` against `schema` and return `{ ok: true, data }` or `{ ok: false, error, cause }`. */
export function tryValidate<T>(schema: z.ZodType<T>, value: unknown): ValidationResult<T> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    return { ok: false, error: formatZodIssues(parsed.error), cause: parsed.error }
  }
  return { ok: true, data: parsed.data }
}

// Helpers ---------------------------------------------------------------------
function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) =>
      issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    )
    .join('; ')
}
