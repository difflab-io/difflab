---
title: Phase 1 invitation token acceptance verification
verdict: pass
target: phase-1
revision: 9a4c2f1
verifier: Authored example, not an executed verification.
---

# Verification: Phase 1 invitation token acceptance verification

## Methodology

Exercised the real HTTP API against an isolated local Postgres database with zero mocked services, and captured desktop UI state in headless Chromium at 1280x720. No mocks or canned recordings were used.

## Evidence

### Valid single-use invite creates membership and rejects replay

- **Artifact:** [invite-accept-before-after.json](./artifacts/phase-1/invite-accept-before-after.json)
- **Source:** bdd
- **Proves:** Exercises real `POST /api/invitations/accept` transaction boundaries and database uniqueness constraints against live Postgres.
- **Observed:** First `POST /api/invitations/accept` returned HTTP `201` with `membership.role = "member"` and `token.consumedAt = "2026-12-19T14:22:08Z"`. Second call with the same token returned HTTP `409` (`INVITATION_ALREADY_USED`) with zero new membership rows.

```json
{
  "firstCall": { "status": 201, "membershipId": "mem_01", "consumedAt": "2026-12-19T14:22:08Z" },
  "secondCall": { "status": 409, "code": "INVITATION_ALREADY_USED" }
}
```

### Invite banner renders project name before acceptance

- **Artifact:** [invite-banner.png](./artifacts/phase-1/invite-banner.png)
- **Source:** supplemental
- **Proves:** Renders the real SvelteKit invitation route in headless Chromium with an unmocked invitation payload from the local API.
- **Observed:** Opened screenshot directly. Header displays `Join Project Atlas`, shows inviter `alex@example.com`, and enables the `Accept invitation` button without clipping at 1280x720.

![Invitation banner showing Project Atlas and enabled Accept invitation button](./artifacts/phase-1/invite-banner.png)

## Issues and Limits

- None.

## Verdict

Pass. Both BDD and supplemental artifacts were opened and inspected directly against commit `9a4c2f1`, with zero defects or verification cheats found.
