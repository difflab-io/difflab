# Workflow: import

Follow these steps in order. Keep source directories read-only at every step.

## 1. Discover sources with the user

1. Ask the user which external workflow system, legacy store, or directories hold their historical runs, specs, plans, reviews, or automated bugfixes. Common examples include custom `.flows/`, `.spec/`, `.plans/`, Spec Kit, OpenSpec, BMAD, Conductor, Gas Town, or repo-local agent folders.
2. Ask whether they also want local agent session logs scanned for historical token spend, models, and harness attribution (for example Antigravity, Codex, Claude Code, OpenCode, Pi, or Cursor) and whether to query GitHub or GitLab PR/MR metadata for branch and diff enrichment.
3. Target the user's Difflab store at `~/.difflab` (or `$DIFFLAB_HOME` when set in the environment).

## 2. Inspect and classify read-only

1. Walk the user-provided paths while pruning `node_modules`, `.git`, `worktrees`, and duplicate archive folders unless the user explicitly asks to include them.
2. Read a small representative sample (3 to 5 files) of each artifact type to learn the exact schema:
   - Flow or run trackers (YAML frontmatter, markdown checklists, JSON/JSONL logs, status strings, branch/PR/issue links, start/end timestamps).
   - Specs and plans (implementation plans, PRDs, task breakdowns).
   - Reviews (code review logs, comment threads, addressed checklists).
   - Automated bugfix, hotfix, or incident runs.
3. Map each discovered repository or project folder to a Difflab workspace key and canonical repository slug (such as `github.com--owner--repo`), verifying against local Git `origin` remotes when available. Ask the user to resolve any ambiguous or renamed repositories.

## 3. Present a dry-run mapping plan

Before writing any file or database record, present a concise table showing:

- Source path and artifact count by type (flows, plans, reviews).
- Target Difflab workspace and repository mapping.
- Canonical flow mapping (`autospec`, `autoplan`, `autoreview`, `autofix`, `automerge`, `autoblame`, or a named custom flow) using `references/format-mapping.md`.
- Every normalization rule and compatibility gap that will be recorded in YAML frontmatter `compatibility_notes` (for example normalized status text, missing step timestamps, missing PR links, or renamed repositories).
- Whether standalone plans or reviews stay as `PLAN.md` / `REVIEW.md` artifacts (recommended, so flow run counts stay authentic) or map to a flow run.

Wait for the user to confirm or adjust the mapping.

## 4. Reshape and write imported artifacts

Always instantiate target files from the installed Difflab import templates via MCP `scaffold` (or `difflab templates scaffold <name> ...` when MCP is unavailable) so imported artifacts keep one consistent provenance format. Run `template_list` or `difflab templates list` first if unsure which templates are installed.

1. For each confirmed flow run, scaffold `FLOW.md` from the `imported-flow` template under `~/.difflab/workspaces/<WORKSPACE>/<repoSlug>/flows/<YYMMDD>-<sourceTag>-<slug>/FLOW.md` (using `$DIFFLAB_HOME` if set). Fill the YAML frontmatter (`title`, `flow`, `status`, `started`, `ended`, `branch`, `issue`, `pr`, `imported: true`, `imported_from`, `legacy_source`, `compatibility_notes`) and steps from the source run following the normalization rules in `references/format-mapping.md`.
2. For each confirmed standalone artifact (`PLAN.md`, `REVIEW.md`, `BLAME.md`, or `ROOTCAUSE.md`), scaffold from the `imported-artifact` template under `plans/`, `reviews/`, `blames/`, or `rootcauses/<YYMMDD>-<sourceTag>-<slug>/` (always leading with the artifact's original `YYMMDD-` date prefix so lists sort chronologically). Fill the YAML provenance frontmatter (including `title` and `compatibility_notes`) and preserve the original content verbatim without rewriting history.
3. Preserve the original historical file modification timestamps on every imported file and directory so imported items keep their real dates. Never overwrite an existing native artifact.
4. Ensure target workspaces and Git remotes exist in Difflab (`~/.difflab/local.sqlite` or the configured remote server).

## 5. Systematically reconcile PRs, issue-tracker links, and sessions

Do not stop after writing files. Reconcile imported runs systematically against the user's forge, issue tracker, and local session stores, tracking progress in a coverage table at every pass:

1. **Index imported `FLOW.md` runs** into the local Difflab SQLite store (`~/.difflab/local.sqlite`) so imported runs appear in metrics and can sync via `difflab sync`.
2. **Link branches and forge PRs/MRs:** Index the repository's pull or merge request catalog once per connected repo (for example via `gh api repos/<owner>/<repo>/pulls?state=all` or `glab`), then match runs missing a PR link in priority order:
   - Exact branch name match against the PR head branch.
   - Exact issue-tracker key in the PR branch, title, or body.
   - Normalized slug-token overlap against PR branch or title within a bounded date window.
   - Nearest PR within a tight window for unnamed review runs. Persist resolved PR URLs, branch names, PR diff stats (lines added/deleted, merged status, review cycles), and bug/fix classification.
3. **Link issue-tracker tickets (Linear, Jira, GitHub Issues):** Ask which issue tracker and team key prefixes the user uses. Extract keys case-insensitively from `FLOW.md`, `PLAN.md`, branch names, PR titles, PR bodies, and linked commits; when tracker MCP or CLI access is available, cross-check open and closed projects to link unlinked runs or reclassify bug tickets accurately.
4. **Attribute local agent sessions and spend:** Scan the user's confirmed local harness stores (for example Antigravity, Codex, Claude Code, OpenCode, Pi, Cursor) to populate per-model token usage, estimated spend, harness attribution, and ownership (individual vs. team). Never fabricate token counts or spend when raw transcripts were pruned; record a compatibility note instead.
5. **Persist and audit the inventory under `~/.difflab/imports/`:** Write both `inventory.md` and `inventory.json` containing:
   - The **Monthly Reconciliation Coverage** table (`Month | Runs | Imported | With Branch | With PR | Merged PRs | With Issue | With Session | Est. Spend`).
   - The **Workspace & Repository Mapping** table (`Workspace | Repository | Imported Runs | With PR | With Issue`).
   - The **Itemized Imported Runs** table (`Date | Workspace | Repo | Flow | Status | Branch | PR | Issue | Harness | Spend | Legacy Source | Compatibility Notes`). Link the user to `inventory.md`, call out any remaining unlinked or unrecorded rows, and ask whether to adjust mappings or run another targeted pass.
