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

- **Artifact:** [invite-accept-before-after.log](./artifacts/phase-1/invite-accept-before-after.log)
- **Source:** bdd (`e2e/api/invitations.spec.ts` — "accepting an invitation creates membership once and rejects replay")
- **Methodology:** Outside-in API run capturing database state before and after acceptance alongside service debug logs (live API and Postgres, no mocks)
- **Observed:** Accepting a valid invite creates one workspace membership and marks the token consumed, while replaying the same token returns HTTP 409 without adding a second member.

**Before acceptance** — workspace member count from independent Postgres query (not API self-report):

```text
memberships count: 0
```

**Action** — first and replay invite requests (from E2E harness CLI output paired with service debug logs):

```text
$ curl -sS -X POST http://127.0.0.1:4878/api/invitations/tok_01/accept
🟢 exit_code: 0
HTTP 201 { "membershipId": "mem_01", "role": "member", "consumedAt": "2026-12-19T14:22:08Z" }
⚪ DEBUG|14:22:08.114: [InvitationService] accepted invite (token=tok_01 membershipId=mem_01 consumedAt=2026-12-19T14:22:08Z)

$ curl -sS -X POST http://127.0.0.1:4878/api/invitations/tok_01/accept
🟢 exit_code: 0
HTTP 409 { "code": "INVITATION_ALREADY_USED" }
🟡 WARN|14:22:09.042: [InvitationService] rejected consumed invite (token=tok_01 reason=already_used)
```

**After replay** — workspace member count from independent Postgres query (not API self-report):

```text
memberships count: 1 (unchanged after replay)
```

### Invite banner renders project name before acceptance

- **Artifact:** [invite-banner.png](./artifacts/phase-1/invite-banner.png)
- **Source:** supplemental (headless Chromium against local server)
- **Methodology:** Live browser UI screenshot (no mocks or replays)
- **Observed:** The invitation banner displays the project name, inviter address, and an enabled accept button with no layout clipping or console errors.

**Result** — live headless Chromium capture against local server:

![Invitation banner showing Project Atlas and enabled Accept invitation button](./artifacts/phase-1/invite-banner.png)

## Issues and Limits

- None.

## Verdict

Pass. Both BDD and supplemental artifacts were opened and inspected directly against commit `9a4c2f1`, with zero defects or verification cheats found; the report passes the reviewer-readability check on its own without requiring source inspection.
