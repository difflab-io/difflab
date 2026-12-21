---
title: Phase 1 deterministic JSON normalizer
status: in progress
branch: feature/json-normalizer
issue: none
---

# Phase 1 deterministic JSON normalizer

## Phases

### Phase 1: Sort object keys deterministically

- [x] Implement `src/normalize.ts` to sort top-level keys alphabetically.
- [ ] Validation
  - [ ] Verify outputs via `/difflab-verify` into `evidence/phase-1-evidence.md`.
