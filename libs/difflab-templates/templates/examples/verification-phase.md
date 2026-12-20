---
title: Phase 1 invitation token acceptance verification
verdict: pass
target: phase-1
revision: 9a4c2f1
verifier: Authored example, not an executed verification.
---

# Verification: Phase 1 invitation token acceptance verification

## Evidence

### Valid single-use invite creates membership and rejects replay

- **Artifact:** [invite-accept-before-after.json](./artifacts/phase-1/invite-accept-before-after.json)
- **Source:** bdd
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
- **Observed:** Opened screenshot directly. Header displays `Join Project Atlas`, shows inviter `alex@example.com`, and enables the `Accept invitation` button without clipping at 1280x720.

![Invitation banner showing Project Atlas and enabled Accept invitation button](./artifacts/phase-1/invite-banner.png)

## Issues and Limits

- None.

## Verdict

Pass. Both BDD and supplemental artifacts were opened and inspected directly against commit `9a4c2f1`, with zero defects or verification cheats found.
