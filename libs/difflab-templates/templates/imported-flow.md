---
title: '{{title}}'
flow: '{{canonical-flow-name}}'
status: '{{Completed | Running | Failed | Cancelled}}'
started: '{{ISO-8601-UTC-start}}'
ended: '{{ISO-8601-UTC-end-or-none}}'
branch: '{{git-branch-or-none}}'
issue: '{{tracker-key-or-none}}'
pr: '{{full-pr-or-mr-url-or-none}}'
imported: true
imported_from: '{{short-source-slug}}'
legacy_source: '{{read-only-original-path}}'
compatibility_notes:
  - '{{normalizations-missing-fields-or-none}}'
---

# Flow run: {{canonical-flow-name}}

> [!NOTE] Imported from legacy `{{source-name}}`. Metadata was normalized to Difflab `FLOW.md` format; see `compatibility_notes` in frontmatter.

## Steps

- [x] 1. {{completed-step-description}}
- [ ] 2. {{skipped-or-incomplete-step-description}}
