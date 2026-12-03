import type { z } from 'zod'

// Types -----------------------------------------------------------------------
/** Contract mapper pairing a Zod DTO schema with domain `toDTO` and `fromDTO` conversions. */
export type DTO<TDomain, TSchema extends z.ZodType, TContext = void> = {
  readonly schema: TSchema
  readonly toDTO: TContext extends void
    ? (domain: TDomain) => z.output<TSchema>
    : (domain: TDomain, context: TContext) => z.output<TSchema>
  readonly fromDTO?: (dto: z.input<TSchema>) => TDomain
}

// API -------------------------------------------------------------------------
/** Define a typed contract mapper between a domain model and a Zod-validated API DTO. */
export function defineDTO<TDomain, TSchema extends z.ZodType, TContext = void>(
  spec: DTO<TDomain, TSchema, TContext>,
): DTO<TDomain, TSchema, TContext> {
  return spec
}
