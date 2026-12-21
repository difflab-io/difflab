---
title: Phase 1 invitation token acceptance verification
verdict: pass
kind: verification
target: phase-1
revision: 9a4c2f1
verifier: Authored example, not an executed verification.
scope_source: mixed
---

# Verification: Phase 1 invitation token acceptance verification

## Scope

- Checked `AGENTS.md` verification guidance: requires live local Postgres API tests and headless Chromium visual checks with zero mocks.
- Phase 1 acceptance criteria: single-use invite token creates membership once, rejects replay with HTTP `409`, and displays project name and inviter on the banner.

## Evidence

### Valid single-use invite creates membership and rejects replay

- **Artifact:** [invite-accept-before-after.json](./artifacts/phase-1/invite-accept-before-after.json)
- **Source:** bdd (`e2e/api/invitations.spec.ts` — "accepting an invitation creates membership once and rejects replay")
- **Methodology:** Outside-in test logs + service debug logs (live API and Postgres, no mocks)
- **Observed:**
  - Before acceptance, zero memberships exist.
  - First accept returns HTTP `201` (`role: "member"`) and marks the token consumed.
  - Replay with the same token is rejected in service debug logs and returns HTTP `409` with membership count unchanged.

```text
--- [test harness] Before ---
memberships count: 0

--- [app debug] InvitationService (first request) ---
🔵 DEBUG|2026-12-19T14:22:08Z: [InvitationService] accepted token=tok_01 membershipId=mem_01 consumedAt=2026-12-19T14:22:08Z

--- [test harness] After first request ---
HTTP 201 { "membershipId": "mem_01", "role": "member", "consumedAt": "2026-12-19T14:22:08Z" }

--- [app debug] InvitationService (replay request) ---
🟡 WARN|2026-12-19T14:22:09Z: [InvitationService] rejected already-consumed token=tok_01

--- [test harness] After replay request ---
HTTP 409 { "code": "INVITATION_ALREADY_USED" } | memberships count: 1 (unchanged)
```

### Invite banner renders project name before acceptance

- **Artifact:** [invite-banner.png](./artifacts/phase-1/invite-banner.png)
- **Source:** supplemental (headless Chromium against local server)
- **Methodology:** Live browser UI screenshot (no mocks or replays)
- **Observed:** Banner shows `Join Project Atlas` and inviter `alex@example.com`, with an enabled `Accept invitation` button and no layout clipping or console errors.

![Invitation banner showing Project Atlas and enabled Accept invitation button](./artifacts/phase-1/invite-banner.png)

## Issues and Limits

- None.

## Verdict

Pass. Both BDD and supplemental artifacts were opened and inspected directly against commit `9a4c2f1`, with zero defects or verification cheats found.
