# Difflab Templates: software architecture

## Overview

`libs/difflab-templates` holds pure parsers and structured contracts for Difflab template-generated artifacts such as `FLOW.md` and `logs.txt`. Keeping artifact parsing decoupled from persistence stores allows `difflab-db` backfills, CLI commands, and future YAML frontmatter migrations (`DIFF-386`) to share one runtime-agnostic parser without pulling database or filesystem dependencies.

## Requirement

### Functional

- Callers parse `FLOW.md` and optional `logs.txt` text into normalized metadata (`rawFlowName`, `rawStatus`, `flowRev`, `branchName`, `externalPrRef`, `externalIssueRef`, step progress, timestamps, and import provenance).
- Callers reuse individual parsing helpers (`extractHandoffPrUrl`, `extractIssueRef`, `parseLogTimestamps`, `parseSlugDateIso`) without duplicating regular expressions across packages.

### Non-Functional

- All parsers remain pure and runtime-agnostic with zero Node.js built-in imports so both server and browser bundles can consume them.
- Invalid timestamps or missing optional fields degrade gracefully to `null` or empty lists rather than throwing.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Backfill["difflab-db<br/>(stores/backfill.ts)"] --> Templates["difflab-templates<br/>(src/flow-artifact.ts)"]
  Templates --> Parsed["ParsedFlowArtifact"]
  Backfill --> RunInput["FlowRunInput<br/>(FlowRunModel)"]
```

- `src/flow-artifact.ts` implements `parseFlowArtifact`, `extractHandoffPrUrl`, `extractIssueRef`, `parseLogTimestamps`, `parseSlugDateIso`, and their input/output types.
- `src/index.ts` re-exports the public API without implementation code.

### Interfaces and Contracts

```ts
export function parseFlowArtifact(input: FlowArtifactInput): ParsedFlowArtifact
export function extractHandoffPrUrl(flowMd: string): string | null
export function extractIssueRef(
  flowMd: string,
  branchName?: string | null,
  slug?: string | null,
): string | null
export function parseLogTimestamps(logsTxt: string): string[]
export function parseSlugDateIso(slug: string): string | null
```

## References

- Database backfill consumer: [../difflab-db/index.md](../difflab-db/index.md)
- Metrics architecture: [../metrics.md](../metrics.md)
