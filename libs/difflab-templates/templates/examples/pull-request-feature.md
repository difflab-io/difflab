## Intent

Let project owners invite teammates to an organization workspace without sharing credentials or reusing invite tokens.

## Changes

- Added single-use invitation tokens with a 24-hour expiry and atomic consumption during acceptance so concurrent requests cannot create duplicate memberships.
- Restricted token creation to workspace owners and mapped expired, already-used, and mismatched-email tokens to deterministic `409` and `403` error codes.
- Kept existing direct-membership endpoints untouched; reviewers should focus on the transaction boundary in invitation acceptance.

## Validation

### Atomic acceptance and replay rejection (before and after API payloads)

First acceptance creates one membership and stamps `consumedAt`; replaying the exact same token fails with `409 INVITATION_ALREADY_USED` and leaves membership counts unchanged.

<details>
<summary>Before/after API transcript (from evidence/artifacts/phase-1/invite-accept-before-after.json)</summary>

```json
{
  "before": { "members": 1, "tokenConsumedAt": null },
  "firstAccept": {
    "status": 201,
    "membershipId": "mem_01",
    "role": "member",
    "tokenConsumedAt": "2026-12-19T14:22:08Z"
  },
  "replayAccept": { "status": 409, "code": "INVITATION_ALREADY_USED", "members": 2 }
}
```

</details>

- Full verification report published to the PR Artifacts tab (`review-evidence.md`, verdict `pass`).

## Further Work

Add invitation resend and owner revocation in a separate change.

## References

- Issue: EX-12 (example)
- Verification: `.difflab/reviews/261219-project-invites/evidence/review-evidence.md`
