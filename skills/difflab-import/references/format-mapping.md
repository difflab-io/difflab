# Format mapping reference

Use this mapping when reshaping artifacts from external workflow systems into Difflab.

## Canonical flow names

Map legacy workflow types to the closest canonical Difflab flow name when the intent matches; otherwise preserve a clean lowercase slug (such as `migrate` or `release`):

| External workflow intent | Canonical Difflab flow | When to use |
| --- | --- | --- |
| Spec -> plan -> implement -> PR / review | `autospec` | End-to-end feature or spec-driven delivery runs. |
| Spec / plan authoring only (no code execution) | `autoplan` | Planning or architecture-only workflows. |
| Automated or structured code review / address loop | `autoreview` | PR review, comment addressing, or review-only runs. |
| Automated bugfix, hotfix, CI repair, or issue fix | `autofix` | Bug reproduction, minimal fix, regression test, and review runs. |
| Automated squash, CI check wait, and merge | `automerge` | Merge-queue or post-approval merge automation. |
| Defect root-cause tracing (`git blame` -> origin PR) | `autoblame` | Incident or regression blame runs. |

## Template mapping

Scaffold every imported artifact from its dedicated Difflab import template via MCP `scaffold` (or `difflab templates scaffold`) rather than duplicating template headings or frontmatter by hand:

| Artifact type | Difflab template | Target path |
| --- | --- | --- |
| Flow run | `imported-flow` | `flows/<YYMMDD>-<sourceTag>-<slug>/FLOW.md` |
| Standalone spec or plan | `imported-artifact` | `plans/<YYMMDD>-<sourceTag>-<slug>/PLAN.md` |
| Standalone code review | `imported-artifact` | `reviews/<YYMMDD>-<sourceTag>-<slug>/REVIEW.md` |
| Standalone blame trace | `imported-artifact` | `blames/<YYMMDD>-<sourceTag>-<slug>/BLAME.md` |
| Standalone root-cause report | `imported-artifact` | `rootcauses/<YYMMDD>-<sourceTag>-<slug>/ROOTCAUSE.md` |

Keep standalone specs and plans that were not executed as a multi-step flow in `plans/` and standalone reviews in `reviews/` rather than fabricating flow runs. Preserve original historical prose verbatim under `## Original content` in `imported-artifact` rather than rewriting legacy documents into native authoring rubrics.

## Status normalization rules

- `Complete`, `Completed`, `Done`, `Merged`, `Stopped-before-merge`, `Review complete`, `Paused` (all non-merge steps done) -> `Completed` (record raw status in `compatibility_notes` whenever the source string was non-standard or merge was skipped).
- `Failed`, `Error`, `Blocked` -> `Failed`.
- `Cancelled`, `Canceled`, `Aborted` -> `Cancelled`.
- `Active`, `In progress`, `Running` -> `Running` (note when no completion marker existed).

## Compatibility notes checklist

Record concise, factual entries in YAML frontmatter `compatibility_notes` whenever applicable:

- Original tool and file schema (for example `Converted from Spec Kit tasks.md` or `Converted from custom .flows/ run log`).
- Renamed or consolidated repositories (for example `Repo mapped (legacy-ui -> design-system)`).
- Non-standard status text that was normalized.
- Missing branch name, PR URL, issue key, or step timestamps (`No step log timestamps (duration unavailable)`).
- Partial step checklists where remaining steps were intentionally skipped or deferred.
- Unmatched session usage (`No local agent session matched; token spend unrecorded`).

## Provenance in the Difflab UI

When `FLOW.md` is scaffolded from `imported-flow` with `imported_from` in YAML frontmatter (or legacy `- **Imported from:**` bullets), Difflab records imported provenance metadata (`imported`, source label, legacy path, and compatibility notes) and surfaces it automatically via:

- `IMPORTED` badges on work-item rows in the **Data** tab.
- `IMPORTED · <source>` header tags and per-run compatibility-note panels in the work-item detail drawer.
