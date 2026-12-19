import type { z } from 'zod'
import { parseLeadingFrontmatter, type FrontmatterSplitResult } from './markdown.js'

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

/** Inferred validated frontmatter type exposed on a parsed artifact document, or `null` when absent. */
export type ArtifactFrontmatterValue<TFrontmatter extends z.ZodType | undefined> =
  TFrontmatter extends z.ZodType ? z.infer<TFrontmatter> | null : null

/** Pre-parsed frontmatter context passed from `defineArtifact.parse` to avoid reparsing YAML. */
export type ArtifactParseContext<TFrontmatter extends z.ZodType | undefined> = {
  readonly split: FrontmatterSplitResult
  readonly frontmatter: ArtifactFrontmatterValue<TFrontmatter>
}

/** Parsed artifact instance pairing immutable parsed `data`, optional validated `frontmatter`, and bound query helpers. */
export type ParsedArtifactDocument<
  TParsed,
  TFrontmatter extends z.ZodType | undefined = undefined,
  TMethods extends ArtifactQueryMethods<TParsed> = Record<string, never>,
> = {
  readonly data: TParsed
  readonly frontmatter: ArtifactFrontmatterValue<TFrontmatter>
} & BoundArtifactMethods<TParsed, TMethods>

/** Definition created by `defineArtifact`, pairing a parser, optional frontmatter schema, and query methods. */
export type ArtifactDefinition<
  TInput,
  TParsed,
  TFrontmatter extends z.ZodType | undefined = undefined,
  TMethods extends ArtifactQueryMethods<TParsed> = Record<string, never>,
> = {
  readonly name: string
  /** Optional Zod schema validating leading YAML frontmatter blocks. */
  readonly frontmatterSchema: TFrontmatter
  /** Parse raw artifact input into a document exposing `data`, validated `frontmatter`, and all bound query methods. */
  readonly parse: (input: TInput) => ParsedArtifactDocument<TParsed, TFrontmatter, TMethods>
  /** Parse raw artifact input directly into its plain structured data object. */
  readonly parseRaw: (input: TInput) => TParsed
  /** Static unbound query methods declared on this artifact definition. */
  readonly methods: TMethods
}

// API -------------------------------------------------------------------------
/**
 * Define a typed Difflab artifact contract pairing a `parse` function, an optional
 * `frontmatterSchema` for YAML frontmatter validation, and query methods bound onto
 * every parsed document so callers can parse once and query ergonomically.
 */
export function defineArtifact<
  TInput,
  TParsed,
  TFrontmatter extends z.ZodType | undefined = undefined,
  TMethods extends ArtifactQueryMethods<TParsed> = Record<string, never>,
>(spec: {
  readonly name: string
  readonly frontmatterSchema?: TFrontmatter
  readonly getMarkdown?: (input: TInput) => string
  readonly parse: (input: TInput, context?: ArtifactParseContext<TFrontmatter>) => TParsed
  readonly methods?: TMethods
}): ArtifactDefinition<TInput, TParsed, TFrontmatter, TMethods> {
  const methods = (spec.methods ?? {}) as TMethods

  return {
    name: spec.name,
    frontmatterSchema: spec.frontmatterSchema as TFrontmatter,
    parseRaw: (input: TInput) => spec.parse(input),
    methods,
    parse(input: TInput): ParsedArtifactDocument<TParsed, TFrontmatter, TMethods> {
      let context: ArtifactParseContext<TFrontmatter> | undefined
      let frontmatter = null as ArtifactFrontmatterValue<TFrontmatter>
      if (spec.frontmatterSchema && spec.getMarkdown) {
        const parsed = parseLeadingFrontmatter(spec.getMarkdown(input), spec.frontmatterSchema)
        frontmatter = parsed.frontmatter as ArtifactFrontmatterValue<TFrontmatter>
        context = { split: parsed.split, frontmatter }
      }
      const data = spec.parse(input, context)
      const bound: Record<string, unknown> = { data, frontmatter }
      for (const [key, fn] of Object.entries(methods)) {
        bound[key] = (...args: never[]) => fn(data, ...args)
      }
      return bound as ParsedArtifactDocument<TParsed, TFrontmatter, TMethods>
    },
  }
}
