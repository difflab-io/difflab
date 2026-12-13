# Root cause: {{title}}

- **Status:** in progress
- **Date:** {{YYYY-MM-DD}}
- **Issue:** {{issue-key-or-url}}
- **Blame artifact:** {{path-to-BLAME.md-or-none}}
- **Originating commit:** {{commit-sha-or-unknown}}
- **Originating PR:** {{pr-ref-or-none}}
- **Originating ticket:** {{ticket-key-or-none}}
- **Originating flow / plan:** {{flow-or-plan-path-or-none}}
- **Recommended scope:** {{minimal-fix | escalate-to-autospec}}

## Symptom

{{Observed failure, stack trace, or incorrect behavior from the user or system perspective.}}

## Reproduction

- **Command or steps:** {{Exact command, test filter, or user steps that reproduce the failure}}
- **Observed:** {{What fails today}}
- **Expected:** {{What should happen instead}}

## Root cause

{{Exact mechanism causing the failure, citing verified file paths, line ranges, and symbols. Separate verified facts from hypotheses.}}

## Originating change and intent

{{Backward trace from the faulty code via `git blame` / `git log` to the introducing commit, PR, original ticket, and originating Difflab `FLOW.md` / `PLAN.md` (reusing verified `BLAME.md` evidence when available). Summarize the original requirement and invariants that the fix must preserve, or state clearly what history is missing.}}

## Minimal fix boundary

- **Smallest change:** {{Concrete, minimal code change required to fix the root cause while preserving the originating intent}}
- **Regression test:** {{Focused test (e2e, integration, or unit) that fails before the fix and passes after}}
- **Out of scope:** {{Unrelated refactors or broader changes that must not be pulled into `autofix`}}
- **Escalation check:** {{Confirm whether this stays a minimal `autofix` or requires escalating to `autospec` due to architectural or schema impact}}

## Verification criteria

- {{Exact repository validation commands and observable assertions that prove the fix}}
