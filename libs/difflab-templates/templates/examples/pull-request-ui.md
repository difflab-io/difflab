## Intent

Show invited teammates the target project name and inviter email before they accept an invitation so they never join the wrong workspace.

## Changes

- Replaced the generic confirmation modal with a scoped invitation banner that renders the workspace name, inviter address, and explicit accept/decline controls.
- Disabled the accept button while the request is in flight and surfaced expired-token errors inline instead of redirecting to a blank page.

## Validation

### Verification

#### Desktop and narrow-viewport invitation banner

- **Methodology:** Live browser UI screenshots + walkthrough video (attached via `gh pr create --attach`, no mocks)
- **Observed:**
  - Banner displays `Join Project Atlas` from `alex@example.com` cleanly at 1280x720 and 390x844.
  - Expired-token alert renders inline without console or hydration errors.

![Before: generic confirmation modal without project context](./artifacts/review/invite-before.png) ![After: invitation banner showing Project Atlas and inviter email](./artifacts/review/invite-after.png)

### Regression Testing

#### Core app tabs and navigation

- **Methodology:** Live browser read-only tab snapshots against isolated local store (no mocks or replays)
- **Observed:** Home, Plans, Reviews, Flows, and Metrics tabs all render cleanly with HTTP `200` and zero console errors.
- Full verification and regression reports published to the PR Artifacts tab (`review-evidence.md`, `regression-testing.md`).

![Primary workspace Home tab rendering cleanly against isolated local store](./artifacts/review/regression-home.png)

## Further Work

None.

## References

- Issue: EX-18 (example)
- Verification: `.difflab/reviews/261219-invite-banner/evidence/review-evidence.md`, `.difflab/reviews/261219-invite-banner/evidence/regression-testing.md`
