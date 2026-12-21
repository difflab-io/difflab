# GitLab capabilities

Use existing authenticated GitLab forge capabilities for merge request metadata, draft creation, ready transition, current user's draft notes, review submission, approval, merge, and pipelines. Confirm the project path, MR internal identifier, authentication, permissions, tier, and project rules; do not infer state solely from a title prefix when structured draft status is available.

Draft notes belong to the authenticated user. Bulk publishing those notes may accept a summary note and reviewer state; an approval is a distinct action and may fail under project approval rules. A comment-only submission publishes current user's draft notes and may include the supplied summary without approving. For an approval, publish the draft notes first, then apply approval only if both actions are supported and authorized; report partial success if approval fails. If the user has no pending notes, an approval or general comment can be submitted using supported operations without inventing inline notes. Preserve an explicitly supplied overall comment; omit it when optional and absent.

Current GitLab documentation describes a `requested_changes` review state on draft-note bulk publication, but availability and blocking behavior vary by version, tier, and project settings. Before rejecting, verify that this instance and the authenticated account support the requested native change-request state and can publish the current user's pending notes with it. If unsupported, stop without publishing notes or replacing the request with an ordinary comment or a disapproval. If the API needs a reason and the user supplied none, ask for one. Do not assert a change-request state from a mere note.

After merging, resolve the resulting base branch SHA and match base-branch pipelines to that SHA and ref. Merge-request and merged-results pipelines are not necessarily post-merge pipelines. Surface pipeline URLs and failing job logs, and distinguish no configured pipeline from one that has not appeared yet. See [merge](../workflows/merge.md).

Official references: [draft notes API](https://docs.gitlab.com/api/draft_notes/), [merge request reviews](https://docs.gitlab.com/user/project/merge_requests/reviews/), and [pipelines API](https://docs.gitlab.com/api/pipelines/). Recheck current instance documentation before using version-dependent operations.

## Native squash merge

For an explicit `--squash`, check project squash options and the instance's merge capability. Request `squash: true` through `PUT /projects/:id/merge_requests/:merge_request_iid/merge`, with the verified expected source `sha`. Do not request source-branch deletion. Stop if project policy prohibits squash or the instance cannot apply it. Never substitute a regular merge followed by history cleanup.

After completion, read merged state, `squash_commit_sha`, and `merge_commit_sha`. Project merge policy can create a merge commit in addition to the squash commit. Identify the actual resulting target-branch commit from the completed operation and observe CI for that SHA/ref, not the intermediate squash commit when a separate merge commit exists. Never change project merge policy implicitly. See the official [merge operation](https://docs.gitlab.com/api/merge_requests/#merge-a-merge-request).

## Verification artifacts and inline media

- **Project uploads API (`POST /projects/:id/uploads`):** Upload approved screenshots, video replays, or verification attachments via authenticated multipart upload (for example `glab api -X POST projects/:id/uploads -F file=@<path>`) and embed the returned Markdown link (`![alt](/uploads/...)` or `[name](/uploads/...)`) inside `## Validation` or a review note. Respect instance upload size limits and confirm before uploading sensitive logs.
- **CI job artifacts (`artifacts:expose_as`):** When verification runs in GitLab CI, expose reports or replays through `artifacts:expose_as` so GitLab links them directly on the MR widget.
- **Compact text and fallbacks:** Embed concise pretty logs and before/after JSON payloads in collapsible `<details>` blocks. Never commit temporary verification media into tracked Git history to host an image URL.
