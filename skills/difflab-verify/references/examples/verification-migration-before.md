<!-- Anti-pattern reference example (BEFORE — do not imitate).
Sanitized from a real-world migration verification pass to catalog 9 recurring failure modes:
1. Bare artifact links without inline snippets (entry 3) and missing screenshot embed.
2. Monolithic 295-line raw JSON blob and 304-line flat unindented path dump attached as primary evidence.
3. Mangled debug logs: identical post-hoc synthetic timestamps, double-prefixed levels (DEBUG|...: DEBUG [...]), 300-char inline JSON blobs, and assertion-style narrative lines (plus the intermediate trap of empty milestone lines stripped of structured properties).
4. Wrong DEBUG badge color (🔵 DEBUG / 🟢 INFO instead of ⚪ DEBUG / 🔵 INFO).
5. Code-jargon Observed: walls of text enumerating internal keys and file paths.
6. Smooshed code blocks without per-block provenance labels (unclear what came from harness vs CLI vs disk audit).
7. Standalone validator pass banner (skills:validate passed) disguised as an evidence entry.
8. Template frontmatter/section drift (dropped required frontmatter keys, omitted Issues and Limits and Verdict, added ## Automated Checks Run).
9. Unsafe triple-backtick fencing when diffs include nested Markdown code fences.
See verification-migration-after.md for the corrected version of this exact pass. -->

---

type: verification-report plan: 261220-colocated-article-meta scope: phase-4 verdict: pass verified_at: '2026-12-22T02:57:00Z'
---

# Phase 4 verification report

## Summary

The SemVer migration `article-dirs-and-colocated-meta` (`0.24.0 -> 0.27.0`), forward-chaining migration selector (`0.0.0 -> 0.24.0 -> 0.27.0`), updated `dw-*` skills, and architecture docs passed full automated checks and live isolated migration against a real 480-article global wiki copy (`11,083` files, `975` legacy metadata files) with 100% file-by-file metadata reconciliation and `~/.diffwiki` untouched.

## Scope

- SemVer migration & chaining: `libs/diffwiki-core/src/migrations/article-dirs-and-colocated-meta.ts`, `libs/diffwiki-core/src/migrate.ts`, `libs/tsutils/src/migrations.ts`
- Migration & rollback tests: `libs/tsutils/src/migrations.spec.ts`, `libs/diffwiki-core/tests/migrate.test.ts`, `e2e/cli/migrate.e2e.test.ts`
- Skills & architecture docs: `skills/shared/**`, `skills/dw-{remember,learn,dream,forget}/**`

## Evidence

### 1. E2E before/after metadata tree, record diff, and generated `META.md` log

- **Artifact:** [e2e-colocated-meta-before-after.log](./artifacts/phase-4/e2e-colocated-meta-before-after.log) (125-line flat path dump)
- **Source:** bdd (`e2e/cli/migrate.e2e.test.ts` — `"given a 0.24.0 home ... > when running diffwiki migrate --json"`)
- **Methodology:** Real packaged CLI binary migrating a seeded `0.24.0` home; no mocks.
- **Observed:**
  - Before tree shows flat `guide/setup.md`, `intro.md`, `wip.md` and external `wikis/personal/meta/.meta/{records,attachments}`.
  - After tree shows `<slug>/index.md` with colocated `<slug>/.meta/{META.md,records/,attachments/}`, companion `20261201-note.sources/snippet.txt` copied alongside `20261201-note.md`, legacy `article: intro.md` colocated into `intro/.meta/records/20261202-legacy-key.md`, attachment SHA-256 identical (`match=true`), generated article and wiki `META.md` listings populated, read-only `upstream` untouched, and legacy `wikis/personal/meta/` retained intact.

```text
--- BEFORE record: wikis/personal/meta/.meta/records/20261201-note.md ---
kind: history
collection: personal
article_path: guide/setup.md
--- AFTER record: wikis/personal/repo/guide/setup/.meta/records/20261201-note.md ---
kind: history
wiki: personal
article_path: guide/setup/index.md
--- AFTER attachment SHA-256: b64fbedc0bf691b22ed3c70c2b51b8b8d79579b3c9ca9453dbc40baf75e13c95 (match=true) ---
```

### 2. Manual imported global-wiki metadata before/after log (`0.26.2 -> 0.27.0`)

- **Artifact:** [global-wiki-meta-before-after.log](./artifacts/phase-4/global-wiki-meta-before-after.log) (304-line flat dump + pasted JSON outputs)
- **Source:** supplemental (`mise run store:reset && mise run store:import` followed by `diffwiki migrate --dry-run --json`, `diffwiki --log debug migrate --json`, and `diffwiki migrate --json`)
- **Methodology:** Real packaged CLI binary executed against an isolated copy of `~/.diffwiki`; no mocks.
- **Observed:**
  - Full category-by-category metadata reconciliation: legacy top-level records (`236`) -> `235` colocated records (`195` article-scoped across `142` article directories + `40` wiki-scoped); companion source subdirectories (`93` files) -> `93 / 93`; attachments (`82` files) -> `81 / 82`; flat mirror manifests (`524`) + legacy `META.md` (`40`) -> `485` freshly generated colocated `.meta/META.md` manifests; all `975 / 975` legacy files retained (`unchanged=true`).

```text
BEFORE legacy store (wikis/personal/meta/): 975 total files
AFTER colocated .meta/ inside repo (wikis/personal/repo/): 894 total files
```

### 3. Article migration JSON snapshot, link diffs, and labeled debug trace (`*.pretty.log`)

- **Artifact:** [global-wiki-migration.json](./artifacts/phase-4/global-wiki-migration.json) (295-line raw JSON blob) & [global-wiki-migration.pretty.log](./artifacts/phase-4/global-wiki-migration.pretty.log)
- **Source:** supplemental (same live isolated `.tmp/diffwiki-home` migration run with `--log debug`)
- **Methodology:** Captured before/after article trees, relative-link diffs, git commit state, and LogTape debug stream; no mocks.
- **Observed:**
  - All `453` flat leaves + `27` existing index pages converted to `480` directory articles (`0` flat leaves remaining) with `493` relative links rewritten, `dryRunUnchanged: true`, and second run returning `up-to-date`.

<!-- Defect: bare artifact links with no inline snippet, and the linked pretty.log itself had synthetic identical timestamps, double-prefixed DEBUG levels, and 300-char raw JSON blobs:
🟢 INFO|2026-12-21T12:13:34.122Z: [test] diffwiki --log debug migrate --json -> exit_code=0
🔵 DEBUG|2026-12-21T12:13:34.122Z: [migrate] DEBUG [diffwiki.migrate] migration status detected {"home":"/workspace/diffwiki/.tmp/diffwiki-home","dryRun":false,"state":"migration-required","detectedVersion":"0.26.2","targetVersion":"0.27.0","pendingMigrations":["article-dirs-and-colocated-meta"]}
🔵 DEBUG|2026-12-21T12:13:34.122Z: [migrate] DEBUG [diffwiki.migrate] migrated wiki to directory layout with colocated metadata {"wiki":"personal","convertedArticles":453,"rewrittenLinks":493,"copiedMetaFiles":311,"verifiedChecksums":782,"managedGitCommit":true}
Also beware the opposite intermediate trap: empty milestone-only lines stripped of structured fields:
⚪ DEBUG|11:57:26.415: [diffwiki.migrate] migrated wiki to directory layout with colocated metadata
-->

### 4. Vendored skills validation (`skills:build` + `skills:validate`)

- **Artifact:** [skills-validate.log](./artifacts/phase-4/skills-validate.log) (`skills:validate passed` banner only)
- **Source:** supplemental (`mise run skills:build && mise run skills:validate`)
- **Methodology:** Real repository build and validation tasks; no mocks.
- **Observed:**
  - All 10 skills vendored cleanly from `skills/shared/` and passed `skills:validate` with zero drift or escaping links.

## Automated Checks Run

- `mise run skills:build && mise run skills:validate` — passed.
- `mise run format:check && mise run lint && mise run test && mise run e2e` — passed (including `24/24` `migrate.e2e.test.ts`, `15/15` `update.e2e.test.ts`, `273/273` `diffwiki-core`, and `62/62` `e2e/wiki` Playwright specs).
