# Blame: {{title}}

- **Status:** in progress
- **Date:** {{YYYY-MM-DD}}
- **Issue:** {{issue-key-or-url}}
- **Confidence:** {{high | medium | low}}
- **Blamed commit:** {{commit-sha-or-none}}
- **Originating PR:** {{pr-ref-or-none}}
- **Originating flow run:** {{flow-run-id-or-none}}
- **Originating author:** {{author-or-bot-or-unknown}}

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
