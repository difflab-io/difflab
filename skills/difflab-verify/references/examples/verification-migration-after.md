---
title: Phase 4 migration, skills, and real personal wiki verification
verdict: pass
kind: verification
target: phase-4
revision: f592b5d
verifier: Authored example (sanitized from a real verification pass).
scope_source: mixed
---

# Verification: Phase 4 migration, skills, and real personal wiki verification

## Scope

- Checked `AGENTS.md` store isolation rules: all local migration checks must run against `.tmp/diffwiki-home` and never modify `~/.diffwiki`.
- Phase 4 goals: migrate flat articles into per-article folders with colocated metadata, rewrite relative links and record headers without losing companion files or backups, verify against a copy of the real personal wiki, and update metadata templates and vendored skills.

## Evidence

### 1. Migration converts flat articles, colocates metadata, and skips read-only wikis

- **Artifact:** [e2e-colocated-meta-before-after.log](./artifacts/phase-4/e2e-colocated-meta-before-after.log), [e2e-colocated-meta-migrate.pretty.log](./artifacts/phase-4/e2e-colocated-meta-migrate.pretty.log)
- **Source:** bdd (`e2e/cli/migrate.e2e.test.ts` — "given a 0.24.0 home with managed, local writable, and read-only wikis plus legacy wikis/<slug>/meta records")
- **Methodology:** Outside-in E2E run capturing the fixture tree before and after migration, unified file diffs, and formatted CLI debug logs
- **Observed:** Managed and local writable wikis moved into article folders with colocated metadata and rewritten links, while the read-only wiki and legacy metadata backup stayed untouched.

**Before migration** — starting fixture on disk (from E2E harness snapshot):

```text
wikis/personal/
├── meta/.meta/{attachments/20261201-note/evidence.txt, records/20261201-note.md, ...}
└── repo/
    ├── guide/setup.md
    ├── intro.md
    └── wip.md
```

**Action** — ran `diffwiki --log debug migrate --json` (from CLI `stderr` paired with `logs/diffwiki.log` timestamps):

```text
⚪ DEBUG|11:57:11.800: [diffwiki.migrate] migration status detected (detectedVersion=0.24.0 targetVersion=0.27.0 pendingMigrations=article-dirs-and-colocated-meta)
⚪ DEBUG|11:57:11.855: [diffwiki.meta] reindexed colocated metadata (wiki=personal pages=3 records=2 deprecated=0 warnings=0)
⚪ DEBUG|11:57:11.925: [diffwiki.migrate] migrated wiki to directory layout with colocated metadata (wiki=personal convertedArticles=3 rewrittenLinks=2 copiedMetaFiles=4 verifiedChecksums=7 managedGitCommit=true)
⚪ DEBUG|11:57:11.929: [diffwiki.migrate] migrated wiki to directory layout with colocated metadata (wiki=local-proj convertedArticles=1 rewrittenLinks=0 copiedMetaFiles=0 verifiedChecksums=1 managedGitCommit=false)
⚪ DEBUG|11:57:11.929: [diffwiki.migrate] skipped read-only wiki "upstream" (wiki=upstream)
⚪ DEBUG|11:57:11.929: [diffwiki.migrate] completed article-dirs-and-colocated-meta migration (wikis=3 migrated=2 skippedReadonly=1 legacyMetaDirsRetained=1)
```

**After migration** — resulting folder tree on disk (from E2E harness snapshot):

```text
wikis/personal/
├── meta/.meta/... (preserved intact)
└── repo/
    ├── .meta/META.md
    ├── guide/setup/
    │   ├── .meta/
    │   │   ├── attachments/20261201-note/evidence.txt
    │   │   ├── records/
    │   │   │   ├── 20261201-note.sources/snippet.txt
    │   │   │   └── 20261201-note.md
    │   │   └── META.md
    │   └── index.md
    └── intro/
        ├── .meta/records/20261202-legacy-key.md
        └── index.md
```

**After migration** — metadata header and relative link rewrites (unified diffs from E2E harness):

```diff
--- wikis/personal/meta/.meta/records/20261201-note.md
+++ wikis/personal/repo/guide/setup/.meta/records/20261201-note.md
  ---
  kind: history
- collection: personal
+ wiki: personal
- article_path: guide/setup.md
+ article_path: guide/setup/index.md
  captured_at: "2026-12-01T00:00:00.000Z"
  ---
  Verbatim evidence.
```

<!-- prettier-ignore -->
~~~diff
--- repo/intro.md
+++ repo/intro/index.md
- See [setup](./guide/setup.md) and [external](https://example.com).
+ See [setup](../guide/setup/index.md) and [external](https://example.com).

  ```md
  [code](./guide/setup.md)
  ```
~~~

### 2. Isolated copy of the real personal wiki migrates cleanly without touching `~/.diffwiki`

- **Artifact:** [global-wiki-before-after.log](./artifacts/phase-4/global-wiki-before-after.log), [global-wiki-migrate.pretty.log](./artifacts/phase-4/global-wiki-migrate.pretty.log)
- **Source:** supplemental (imported `~/.diffwiki` into `.tmp/diffwiki-home` via `mise run store:import`, then ran live `diffwiki migrate`)
- **Methodology:** Manual testing session combining CLI debug logs with an independent before/after filesystem scan of `.tmp/diffwiki-home` and `~/.diffwiki`
- **Observed:** All 461 flat articles, 511 relative links, and 415 metadata files migrated in 2.0 seconds with every checksum verified and `~/.diffwiki` untouched at `0.26.2`.

**Before migration** — sample folder in `.tmp/diffwiki-home` after `mise run store:import` (from verifier disk scan):

```text
wikis/personal/repo/go/
├── testing/
│   └── bdd-testing-in-go.md
├── organize-go-source-files.md
└── readable-go-source-and-tests.md
```

**Action** — ran `diffwiki --log debug migrate --json` against `.tmp/diffwiki-home` (from CLI `stderr` paired with `logs/diffwiki.log` timestamps):

```text
⚪ DEBUG|11:57:24.401: [diffwiki.migrate] migration status detected (detectedVersion=0.26.2 targetVersion=0.27.0 pendingMigrations=article-dirs-and-colocated-meta)
⚪ DEBUG|11:57:25.893: [diffwiki.meta] reindexed colocated metadata (wiki=personal pages=488 records=241 deprecated=0 warnings=0)
⚪ DEBUG|11:57:26.415: [diffwiki.migrate] migrated wiki to directory layout with colocated metadata (wiki=personal convertedArticles=461 rewrittenLinks=511 copiedMetaFiles=415 verifiedChecksums=894 managedGitCommit=true)
⚪ DEBUG|11:57:26.415: [diffwiki.migrate] completed article-dirs-and-colocated-meta migration (wikis=1 migrated=1 skippedReadonly=0 legacyMetaDirsRetained=1)
```

**After migration** — same article moved into its own folder with colocated records and companion `.sources/` (from verifier disk scan):

```text
wikis/personal/repo/go/readable-go-source-and-tests/
├── .meta/
│   ├── records/
│   │   ├── 20261023T063030172Z-8c08e107.sources/go-verification.txt
│   │   ├── 20261022T112725917Z-acd927fd.md
│   │   └── 20261023T063030172Z-8c08e107.md
│   └── META.md
└── index.md
```

**After migration** — legacy `article:` key normalized on a real personal record (unified diff from verifier disk scan):

```diff
--- wikis/personal/meta/agent-behavior/.meta/records/20261120T214823630Z-0b99aea4.md
+++ wikis/personal/repo/agent-behavior/code-organization/utility-extensions-and-standard-errors/.meta/records/20261120T214823630Z-0b99aea4.md
  ---
  kind: history
- collection: agent-behavior
+ wiki: personal
- article: code-organization/utility-extensions-and-standard-errors.md
+ article_path: agent-behavior/code-organization/utility-extensions-and-standard-errors/index.md
  captured_at: 2026-11-20T16:48:00-05:00
  ---
  ... (body unchanged)
```

**Post-migration audit** — counts computed independently by scanning `.tmp/diffwiki-home` and `~/.diffwiki` on disk (not CLI self-report):

| Item | Before (`0.26.2`) | After (`0.27.0`) | Notes |
| --- | --: | --: | --- |
| Total articles | 488 (461 flat + 27 `index.md`) | 488 `<slug>/index.md` | 0 flat articles left |
| Metadata records | 248 legacy | 247 colocated | 1 exact duplicate skipped |
| Companion `.sources/` files | 87 legacy | 87 colocated | All preserved |
| Attachments | 82 legacy | 81 colocated | 1 exact duplicate skipped |
| `META.md` indexes | 40 topic indexes | 489 indexes | 488 article + 1 wiki root |
| Legacy backup (`wikis/personal/meta/`) | 985 files | 985 files | Untouched on disk |
| Live `~/.diffwiki` | `0.26.2` | `0.26.2` | Completely untouched |

### 3. Migrated personal wiki renders cleanly in the browser

- **Artifact:** [global-wiki-migrated-ui.png](./artifacts/phase-4/global-wiki-migrated-ui.png)
- **Source:** supplemental (started local `wiki-server` against `.tmp/diffwiki-home` and opened `/personal/go/readable-go-source-and-tests` in headless Chromium)
- **Methodology:** Live browser page render and console error check
- **Observed:** The migrated article renders with working cross-article links, tags, and a sidebar free of hidden `.meta` folders or browser console errors.

**Result** — live headless Chromium capture against migrated `.tmp/diffwiki-home`:

![Migrated personal wiki article rendering cleanly with rewritten links and sidebar](./artifacts/phase-4/global-wiki-migrated-ui.png)

### 4. Metadata templates and vendored skills expose the new colocated layout

- **Artifact:** [meta-templates-and-skills.log](./artifacts/phase-4/meta-templates-and-skills.log)
- **Source:** supplemental (live `diffwiki templates list --category meta` against `.tmp/diffwiki-home` plus direct read of `skills/dw-remember/SKILL.md`)
- **Methodology:** Live CLI output and vendored skill file check
- **Observed:** All nine metadata templates are registered and vendored agent skills instruct writers to store records in colocated `.meta/` folders and deprecate overturned guidance.

**From live CLI output** (`diffwiki templates list --category meta`):

```text
codebase-learning        Architecture or implementation pattern mined from a repository via dw-learn repo.
dream-learning           Keep one dream change inspectable through its raw evidence and observed result.
external-source-extract  Store retrieved documentation, web page, or paper excerpts with their origin.
external-source-learning Distilled takeaway from external docs, papers, or repos linked to raw verbatim extracts.
history                  Preserve original user requests, verbatim harness sessions, human review feedback, session outputs, and source code.
incident-learning        Root-cause and fix provenance from a bug, outage, or regression with Before/After snippets.
pr-learning              Human PR or MR review feedback with verbatim reviewer comments and commit Before/After snippets.
session-learning         Reusable takeaway extracted from a session with verbatim feedback and Before/After snippets.
session-summary          Concise goal, outcome, and verbatim user requests from a coding or research session.
```

## Issues and Limits

- Live `~/.diffwiki` remains intentionally unmigrated at `0.26.2`; migration was verified against an isolated copy in `.tmp/diffwiki-home`.

## Verdict

Pass. Every E2E snapshot, real personal-wiki migration log, independent disk audit, and browser screenshot was inspected directly with zero data loss or defects found, and the report passes the reviewer-readability check on its own without reading implementation code.
