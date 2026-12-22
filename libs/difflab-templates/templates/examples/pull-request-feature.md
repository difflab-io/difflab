## Intent

Let project owners invite teammates to an organization workspace without sharing credentials or reusing invite tokens.

## Changes

- Added single-use invitation tokens with a 24-hour expiry and atomic consumption during acceptance so concurrent requests cannot create duplicate memberships.
- Restricted token creation to workspace owners and mapped expired, already-used, and mismatched-email tokens to deterministic `409` and `403` error codes.
- Kept existing direct-membership endpoints untouched; reviewers should focus on the transaction boundary in invitation acceptance.

## Validation

### Testing

- Verified live against tandem `difflab-io` preview branch `feature/invite-emails` (`DIFFLAB_E2E_LIVE_LLM=1`, not run in commit CI).

### Verification

#### Atomic acceptance and replay rejection

- **Methodology:** Outside-in test logs + service debug logs (live API and Postgres, no mocks)
- **Observed:**
  - First acceptance returns HTTP `201` and stamps `consumedAt`.
  - Replay with the same token returns HTTP `409` (`INVITATION_ALREADY_USED`) and leaves membership count unchanged.

<details>
<summary>Before/after API transcript</summary>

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

### Regression Testing

#### Core workspace navigation and member listing

- **Methodology:** Live browser read-only tab snapshots + API pretty logs (headless Chromium, no mocks)
- **Observed:** Workspace home, member settings, and primary navigation tabs all load with HTTP `200` and zero console errors.
- Full verification and regression reports published to the PR Artifacts tab (`review-evidence.md`, `regression-testing.md`).

<details>
<summary>Baseline member listing API check</summary>

```text
$ curl -sS http://127.0.0.1:4878/api/workspaces/atlas/members
🟢 exit_code: 0
HTTP 200 { "members": [{ "id": "mem_01", "role": "member" }], "consoleErrors": 0 }
```

</details>

## Further Work

Add invitation resend and owner revocation in a separate change.

## References

- Issue: EX-12 (example)
- Verification: `.difflab/reviews/261219-project-invites/evidence/review-evidence.md`, `.difflab/reviews/261219-project-invites/evidence/regression-testing.md`
