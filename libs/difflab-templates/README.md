# difflab-templates

Shared workspace library owning Difflab's bundled document templates, filesystem scaffolding service, and pure structured artifact parsers (`FLOW.md`, `PLAN.md`, `REVIEW.md`, `BLAME.md`, `ROOTCAUSE.md`, `imported-artifact.md`, and `logs.jsonl` / legacy `logs.txt`).

## Entry Points

- `difflab-templates`: pure, runtime-agnostic artifact contracts (`defineArtifact`, `FlowArtifact`, `PlanArtifact`, `ReviewArtifact`, `BlameArtifact`, `RootCauseArtifact`, `ImportedArtifact`, `ProgressLogArtifact`, Zod frontmatter schemas, `parseFrontmatter`, `serializeYamlFrontmatter`, `parseArtifactMarkdownMeta`, and error types). Parses YAML frontmatter (including `title` and `flow`) first with backward-compatible Markdown-body fallback. Safe in browser and server bundles.
- `difflab-templates/source`: bundled template catalog (`catalog`) and Bun text-import source (`embeddedSource`) backed by `templates/`.
- `difflab-templates/service`: Node/Bun filesystem `TemplateService` for unpacking, inspecting, and scaffolding templates into `$DIFFLAB_HOME/templates/` and `.difflab/` workspace stores.

## Use

```ts
import { FlowArtifact, PlanArtifact } from 'difflab-templates'
import { TemplateService } from 'difflab-templates/service'

const service = new TemplateService()
const planPath = await service.scaffoldFromTemplate(
  'spec-driven-plan',
  cwd,
  '.difflab/plans/261215-demo',
  'PLAN.md',
)
const flow = FlowArtifact.parse({ slug: '261215-autospec', flowMd, logsTxt })
```

## Develop

```bash
mise run //libs/difflab-templates:install
mise run //libs/difflab-templates:test
mise run //libs/difflab-templates:lint
```

The package requires Bun 1.4.2 or later. This package is internal and is not published.
