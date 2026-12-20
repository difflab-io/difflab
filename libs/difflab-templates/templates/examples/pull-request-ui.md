## Intent

Show invited teammates the target project name and inviter email before they accept an invitation so they never join the wrong workspace.

## Changes

- Replaced the generic confirmation modal with a scoped invitation banner that renders the workspace name, inviter address, and explicit accept/decline controls.
- Disabled the accept button while the request is in flight and surfaced expired-token errors inline instead of redirecting to a blank page.

## Validation

### Desktop and narrow-viewport invitation flow (attached via `gh pr create --attach`)

Opened and inspected both screenshots directly against commit `9a4c2f1`: the banner displays `Join Project Atlas` from `alex@example.com`, keeps action buttons aligned at 1280x720 and 390x844, and renders the inline expired-token alert without console errors.

![Before: generic confirmation modal without project context](./artifacts/review/invite-before.png) ![After: invitation banner showing Project Atlas and inviter email](./artifacts/review/invite-after.png)

- Walkthrough recording attached inline via `--attach './artifacts/review/invite-flow.webm#Invitation acceptance walkthrough'`.
- Full reviewer verification report published to the PR Artifacts tab (`review-evidence.md`, verdict `pass`).

## Further Work

None.

## References

- Issue: EX-18 (example)
- Verification: `.difflab/reviews/261219-invite-banner/evidence/review-evidence.md`
