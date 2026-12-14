# Difflab Templates: software architecture

## Overview

`libs/difflab-templates` holds pure artifact definitions and parsers for Difflab template-generated documents such as `FLOW.md` and `logs.txt`. Every artifact contract is declared through `defineArtifact`, pairing a pure `parse` function, an optional `frontmatterSchema` (reserved for YAML frontmatter in `DIFF-386`), and bound query methods so callers parse once and query typed artifact state without coupling to database or filesystem stores.

## Requirement

### Functional

- Callers define new template artifacts declaratively through `defineArtifact({ name, frontmatterSchema?, parse, methods? })`.
- Callers parse `FLOW.md` and optional `logs.txt` text via `FlowArtifact.parse(input)` into a document combining immutable `data` with bound query helpers (`isRunning`, `isImported`, `hasPr`, `completionRatio`).
- Callers reuse individual parsing helpers (`extractHandoffPrUrl`, `extractIssueRef`, `parseLogTimestamps`, `parseSlugDateIso`) without duplicating regular expressions across packages.

### Non-Functional

- All artifact definitions remain pure and runtime-agnostic with zero Node.js built-in imports so both server and browser bundles can consume them.
- Invalid timestamps or missing optional fields degrade gracefully to `null` or empty lists rather than throwing.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Backfill["difflab-db<br/>(stores/backfill.ts)"] --> FlowDef["FlowArtifact<br/>(defineArtifact in flow-artifact.ts)"]
  FlowDef --> Contract["defineArtifact<br/>(src/artifact.ts)"]
  FlowDef --> Doc["ParsedArtifactDocument<br/>(data + bound query methods)"]
  Backfill --> RunInput["FlowRunInput<br/>(FlowRunModel)"]
```

- `src/artifact.ts` defines `defineArtifact` and its `ArtifactDefinition` / `ParsedArtifactDocument` contracts (with a `TODO(DIFF-386)` hook for optional YAML frontmatter extraction and Zod validation).
- `src/flow-artifact.ts` defines `FlowArtifact` via `defineArtifact` alongside `parseFlowArtifact`, `extractHandoffPrUrl`, `extractIssueRef`, `parseLogTimestamps`, and `parseSlugDateIso`.
- `src/index.ts` re-exports the public API without implementation code.

### Interfaces and Contracts

```ts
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
}): ArtifactDefinition<TInput, TParsed, TFrontmatter, TMethods>

export const FlowArtifact: ArtifactDefinition<
  FlowArtifactInput,
  ParsedFlowArtifact,
  undefined,
  {
    isRunning(parsed: ParsedFlowArtifact): boolean
    isImported(parsed: ParsedFlowArtifact): boolean
    hasPr(parsed: ParsedFlowArtifact): boolean
    completionRatio(parsed: ParsedFlowArtifact): number | null
  }
>
```

## References

- Database backfill consumer: [../difflab-db/index.md](../difflab-db/index.md)
- Metrics architecture: [../metrics.md](../metrics.md)
- YAML frontmatter migration: `DIFF-386`
