---
title: '{{title}}'
status: in progress
date: '{{YYYY-MM-DD}}'
issue: '{{issue-key-or-url}}'
confidence: '{{high | medium | low}}'
blamed_commit: '{{commit-sha-or-none}}'
originating_pr: '{{pr-ref-or-none}}'
originating_flow_run: '{{flow-run-id-or-none}}'
originating_author: '{{author-or-bot-or-unknown}}'
---

# Blame: {{title}}

## Symptom

{{Short summary of the reported bug, failing check, or revert/hotfix trigger.}}

## Affected files and symbols

- `{{path/to/file.ts}}`: {{line range, symbol, and observed failure}}

## Attribution trace

{{Ordered evidence from symptom to introducing change: explicit revert/PR link if present, `git blame` / `git log` trace, and matching `flow_runs` lookup. Separate verified facts from inference.}}

## Confidence and limitations

{{Why the confidence level is high, medium, or low. If history is inconclusive, state clearly that `blamedFlowRunId` is `null` and explain what evidence is missing.}}

## Next steps

- {{Suggested follow-up: invoke `difflab-rootcause` / `autofix`, post summary to the issue tracker, or request human review if confidence is low.}}
