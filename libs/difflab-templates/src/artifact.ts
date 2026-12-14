import type { z } from 'zod'

// Types -----------------------------------------------------------------------
/** Dictionary of query methods operating on a parsed artifact payload. */
export type ArtifactQueryMethods<TParsed> = Record<
  string,
  (parsed: TParsed, ...args: never[]) => unknown
>

/** Bound query methods exposed directly on a parsed artifact document (`doc.<method>(...)`). */
export type BoundArtifactMethods<TParsed, TMethods extends ArtifactQueryMethods<TParsed>> = {
  readonly [K in keyof TMethods]: TMethods[K] extends (
    parsed: TParsed,
    ...args: infer TArgs
  ) => infer TReturn
    ? (...args: TArgs) => TReturn
    : never
}

/** Parsed artifact instance pairing immutable parsed `data` with bound query helpers. */
export type ParsedArtifactDocument<
  TParsed,
  TMethods extends ArtifactQueryMethods<TParsed> = Record<string, never>,
> = {
  readonly data: TParsed
} & BoundArtifactMethods<TParsed, TMethods>

/** Definition created by `defineArtifact`, pairing a parser, optional frontmatter schema, and query methods. */
export type ArtifactDefinition<
  TInput,
  TParsed,
  TFrontmatter extends z.ZodType | undefined = undefined,
  TMethods extends ArtifactQueryMethods<TParsed> = Record<string, never>,
> = {
  readonly name: string
  /** Optional Zod schema for structured YAML frontmatter (TODO(DIFF-386): parse and validate YAML frontmatter blocks). */
  readonly frontmatterSchema: TFrontmatter
  /** Parse raw artifact input into a document exposing `data` plus all bound query methods. */
  readonly parse: (input: TInput) => ParsedArtifactDocument<TParsed, TMethods>
  /** Parse raw artifact input directly into its plain structured data object. */
  readonly parseRaw: (input: TInput) => TParsed
  /** Static unbound query methods declared on this artifact definition. */
  readonly methods: TMethods
}

// API -------------------------------------------------------------------------
/**
 * Define a typed Difflab artifact contract pairing a `parse` function, an optional
 * `frontmatterSchema` (reserved for YAML frontmatter in DIFF-386), and query methods
 * bound onto every parsed document so callers can parse once and query ergonomically.
 */
export function defineArtifact<
  TInput,
  TParsed,
  TFrontmatter extends z.ZodType | undefined = undefined,
  TMethods extends ArtifactQueryMethods<TParsed> = Record<string, never>,
>(spec: {
  readonly name: string
  readonly frontmatterSchema?: TFrontmatter
  readonly parse: (input: TInput) => TParsed
  readonly methods?: TMethods
}): ArtifactDefinition<TInput, TParsed, TFrontmatter, TMethods> {
  const methods = (spec.methods ?? {}) as TMethods

  return {
    name: spec.name,
    frontmatterSchema: spec.frontmatterSchema as TFrontmatter,
    parseRaw: spec.parse,
    methods,
    parse(input: TInput): ParsedArtifactDocument<TParsed, TMethods> {
      // TODO(DIFF-386): extract and validate YAML frontmatter against `spec.frontmatterSchema` when present.
      const data = spec.parse(input)
      const bound: Record<string, unknown> = { data }
      for (const [key, fn] of Object.entries(methods)) {
        bound[key] = (...args: never[]) => fn(data, ...args)
      }
      return bound as ParsedArtifactDocument<TParsed, TMethods>
    },
  }
}
