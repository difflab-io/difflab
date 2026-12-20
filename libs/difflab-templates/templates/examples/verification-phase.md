---
title: Phase 1 invitation token acceptance verification
verdict: pass
target: phase-1
revision: 9a4c2f1
verifier: Authored example, not an executed verification.
---

# Verification: Phase 1 invitation token acceptance verification

## Methodology

BDD suite (`e2e/api/invitations.spec.ts`) ran the local `difflab-web` server against an isolated live Postgres database with service debug logging and outside-in before/after payload logging enabled; verification inspected the produced BDD artifacts directly, plus a live headless Chromium screenshot at 1280x720 for UI rendering. No mocks or replays were used.

## Evidence

### Valid single-use invite creates membership and rejects replay

- **Artifact:** [invite-accept-before-after.json](./artifacts/phase-1/invite-accept-before-after.json)
- **Source:** bdd (`e2e/api/invitations.spec.ts` — "accepting an invitation creates membership once and rejects replay")
- **Proves:** Verifies `e2e/api/invitations.spec.ts` sends live HTTP requests to the real `POST /api/invitations/accept` route backed by live Postgres and `InvitationService` without mocking the database, auth middleware, or token store.
- **Observed:** Outside-in test-harness logs captured by `e2e/api/invitations.spec.ts` show zero membership rows before the call, HTTP `201` (`membership.role = "member"`) on the first request, and HTTP `409` (`INVITATION_ALREADY_USED`) on replay; paired internal debug logs from `InvitationService` confirm the single-use `consumedAt` guard rejected the second call before any insert.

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
- **Source:** supplemental (headless Chromium against local `difflab-web`)
- **Proves:** Verifies the real SvelteKit invitation route renders an unmocked invitation payload from the local API and Postgres database in a real browser.
- **Observed:** Opened the captured screenshot directly. The rendered banner displays `Join Project Atlas`, shows inviter `alex@example.com`, and enables the `Accept invitation` button without clipping at 1280x720.

![Invitation banner showing Project Atlas and enabled Accept invitation button](./artifacts/phase-1/invite-banner.png)

## Issues and Limits

- None.

## Verdict

Pass. Both BDD and supplemental artifacts were opened and inspected directly against commit `9a4c2f1`, with zero defects or verification cheats found.
