# Difflab Templates: software architecture

## Overview

`libs/difflab-templates` is the single workspace source of truth for Difflab's bundled Markdown/YAML document templates, template unpacking and scaffolding (`TemplateService`), and pure structured artifact parsers (`FLOW.md`, `PLAN.md`, `BATCH.md`, `HOOK.md`, `REVIEW.md`, `BLAME.md`, `ROOTCAUSE.md`, `imported-artifact.md`, `verification-report.md`, and `logs.jsonl` / legacy `logs.txt`). Every artifact contract is declared through `defineArtifact`, pairing a pure `parse` function, a Zod `frontmatterSchema` for leading YAML frontmatter, and bound query methods so callers parse once and query typed artifact state without duplicating regex parsers across packages.

## Requirement

### Functional

- Callers define new template artifacts declaratively through `defineArtifact({ name, frontmatterSchema?, getMarkdown?, parse, methods? })`.
- Callers parse `FLOW.md`, `PLAN.md`, `BATCH.md`, `HOOK.md`, `REVIEW.md`, `BLAME.md`, `ROOTCAUSE.md`, `imported-artifact.md`, `verification-report.md`, and `logs.jsonl` / legacy `logs.txt` through dedicated typed contracts (`FlowArtifact`, `PlanArtifact`, `BatchArtifact`, `HookArtifact`, `ReviewArtifact`, `BlameArtifact`, `RootCauseArtifact`, `ImportedArtifact`, `VerificationArtifact`, `ProgressLogArtifact`) plus `parseFrontmatter`, `parseArtifactMarkdownMeta`, `formatProgressLogRecord`, `convertProgressLogToJsonl`, and shared extraction helpers.
- Structured artifact parsers read Zod-validated YAML frontmatter (including explicit `title` and `flow` fields) first and fall back to legacy Markdown-body bullets (`- **Key:** Value` and `## Compatibility notes`) and heading prefixes for historical artifacts.
- Auditable version-to-version upgrade guides live under `skills/difflab-migrate/references/migrations/` so existing local stores can be upgraded safely without opaque CLI bulk file rewrites.
- CLI and tooling callers list, inspect, unpack, and scaffold all bundled templates and reference examples through `TemplateService` (`difflab-templates/service`) and `embeddedSource` (`difflab-templates/source`) without overwriting user customizations or following unsafe symlinks.
- Freshly scaffolded templates containing unfilled placeholders (`{{...}}`, `{ { ... } }`, `[...]`, `none`, `unknown`) and malformed YAML frontmatter degrade cleanly to `null` or empty lists without throwing or leaking template tokens into structured fields.

### Non-Functional

- The root entry point (`difflab-templates`) remains 100% pure and runtime-agnostic with zero `node:*` built-in imports and zero Bun-specific text import attributes so Vite/SvelteKit browser and server bundles can import it safely.
- Filesystem scaffolding and Bun text imports stay isolated behind explicit subpath exports (`difflab-templates/service` and `difflab-templates/source`).
- Invalid timestamps, malformed log lines, and missing optional fields degrade gracefully rather than throwing, while filesystem safety violations raise typed `DifflabTemplateError` subclasses.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  subgraph Tpl["libs/difflab-templates"]
    Pure["Root (.) — src/index.ts<br/>defineArtifact + pure parsers<br/>(Flow, Plan, Batch, Hook, Review, Blame, RootCause, Imported, Verification, ProgressLog, MarkdownMeta)"]
    Source["Subpath (./source) — src/source.ts<br/>catalog + embeddedSource"]
    Service["Subpath (./service) — src/service.ts<br/>TemplateService + repo-store check"]
    Assets["templates/ (24 templates + 13 examples)"]
    Source --> Assets
    Service --> Source
  end

  CLI["apps/difflab-cli<br/>(cli.ts, setup/, templates/tools.ts)"] --> Service
  CLI --> Source
  DB["libs/difflab-db<br/>(stores/backfill.ts)"] --> Pure
  Storage["libs/difflab-storage<br/>(local-store.ts)"] --> Pure
  Web["apps/difflab-web<br/>(SSR + Vite bundles)"] -.-> Pure
```

- `templates/` stores the canonical Markdown and YAML document templates plus reference examples under `templates/examples/`.
- `src/artifact.ts` defines `defineArtifact` and its `ArtifactDefinition` / `ParsedArtifactDocument` contracts with optional Zod YAML frontmatter extraction and validation.
- `src/errors.ts` defines the `DifflabTemplateError` base class and `TemplateError`, `UnknownTemplateError`, `TemplateSourceError`, and `TemplateDestinationExistsError`.
- `src/common.ts` centralizes shared base Zod frontmatter schemas (`baseArtifactFrontmatterSchema`, `importProvenanceFrontmatterSchema`) and shared artifact header parsing (`parseCommonArtifactHeader`, `extractEnumField`, `extractUrlOrValueField`, `extractIssueRef`, `parseSlugDateIso`) for fields common across templates (`title`, `status`, `date`, `branchName`, `issueRef`, `pr`).
- `src/markdown.ts` centralizes shared pure YAML/Markdown helpers (`splitLeadingFrontmatter` backed by `yaml`, `parseFrontmatter`, `serializeYamlFrontmatter`, `parseArtifactMarkdownMeta`, `extractMetadataField`, `extractMarkdownSection`, `extractBulletItems`, `isTemplatePlaceholder`, `cleanTemplateText`, `cleanOptionalValue`, `extractFirstUrl`, and reusable Zod frontmatter field schemas).
- `src/artifacts/` isolates one `defineArtifact` contract per artifact kind (`progress-log.ts`, `flow-artifact.ts`, `plan-artifact.ts`, `batch-artifact.ts`, `hook-artifact.ts`, `review-artifact.ts`, `blame-artifact.ts`, `root-cause-artifact.ts`, `imported-artifact.ts`, and `verification-artifact.ts`) away from core library plumbing (`artifact.ts`, `common.ts`, `markdown.ts`, `errors.ts`, `service.ts`, `source.ts`).
- `src/source.ts` (`difflab-templates/source`) declares the template `catalog` and `embeddedSource` via Bun `with { type: 'text' }` imports (plus `src/templates.d.ts` ambient module declarations).
- `src/service.ts` (`difflab-templates/service`) implements `TemplateService` (`listTemplates`, `inspectTemplates`, `scaffoldFromTemplate`), including self-contained `.difflab` symlink validation and legacy `projects/ -> workspaces/` migration via `difflab-config` and `utils/fsx`.
- `src/index.ts` re-exports only pure contracts, helpers, and error types with zero implementation code.

### Interfaces and Contracts

```ts
// Root entry point: 'difflab-templates' (pure, browser-safe)
export function defineArtifact<
  TInput,
  TParsed,
  TFrontmatter extends z.ZodType | undefined = undefined,
  TMethods extends ArtifactQueryMethods<TParsed> = Record<string, never>,
>(spec: {
  readonly name: string
  readonly frontmatterSchema?: TFrontmatter
  readonly getMarkdown?: (input: TInput) => string
  readonly parse: (input: TInput) => TParsed
  readonly methods?: TMethods
}): ArtifactDefinition<TInput, TParsed, TFrontmatter, TMethods>

export const FlowArtifact: ArtifactDefinition<FlowArtifactInput, ParsedFlowArtifact, typeof flowFrontmatterSchema, ...>
export const PlanArtifact: ArtifactDefinition<PlanArtifactInput, ParsedPlanArtifact, typeof planFrontmatterSchema, ...>
export const BatchArtifact: ArtifactDefinition<BatchArtifactInput, ParsedBatchArtifact, typeof batchFrontmatterSchema, ...>
export const HookArtifact: ArtifactDefinition<HookArtifactInput, ParsedHookArtifact, typeof hookFrontmatterSchema, ...>
export const ReviewArtifact: ArtifactDefinition<ReviewArtifactInput, ParsedReviewArtifact, typeof reviewFrontmatterSchema, ...>
export const BlameArtifact: ArtifactDefinition<BlameArtifactInput, ParsedBlameArtifact, typeof blameFrontmatterSchema, ...>
export const RootCauseArtifact: ArtifactDefinition<RootCauseArtifactInput, ParsedRootCauseArtifact, typeof rootCauseFrontmatterSchema, ...>
export const ImportedArtifact: ArtifactDefinition<ImportedArtifactInput, ParsedImportedArtifact, typeof importedArtifactFrontmatterSchema, ...>
export const VerificationArtifact: ArtifactDefinition<VerificationArtifactInput, ParsedVerificationArtifact, typeof verificationFrontmatterSchema, ...>
export const ProgressLogArtifact: ArtifactDefinition<string, ParsedProgressLog, undefined, ...>

// Subpath: 'difflab-templates/source'
export const catalog: TemplateInfo[]
export const embeddedSource: TemplateSource

// Subpath: 'difflab-templates/service'
export class TemplateService {
  constructor(options?: TemplateServiceOptions)
  listTemplates(): Promise<TemplateInfo[]>
  inspectTemplates(): Promise<TemplateInspection>
  scaffoldFromTemplate(name: string, cwd: string, path: string, filename: string): Promise<string>
}
```

## References

- CLI consumer: [../difflab-cli/index.md](../difflab-cli/index.md)
- Database backfill consumer: [../difflab-db/index.md](../difflab-db/index.md)
- Local storage consumer: [../difflab-storage/index.md](../difflab-storage/index.md)
- Metrics architecture: [../metrics.md](../metrics.md)
- YAML frontmatter migration: `DIFF-386`
