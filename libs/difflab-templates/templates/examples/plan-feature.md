---
title: Invite teammates to a project
status: draft
branch: feature/project-invites
issue: EX-12
---

# Invite teammates to a project

## Intent

Project owners need to invite teammates without sharing credentials. Recipients should know which project they are joining before accepting.

## Requirements

- An owner can send an invite to a valid email address and see its pending state.
- Only the intended recipient can accept; expired or used invites fail without changing membership.
- Bulk invitations and organization-level roles are out of scope.

## Design

### Big Ideas

```mermaid
flowchart LR
  HTTP["HTTP handler"] --> Service["Invitation service<br/>eligibility and acceptance"]
  Service --> Store["Invitation store<br/>atomic membership + consumption"]
  Service --> Queue["Existing mail queue"]
```

Store only the token hash. Save before queueing delivery. An email outage must not lose the invitation.

```mermaid
flowchart TD
  Accept["Recipient accepts"] --> Check{"Correct recipient,<br/>unused and unexpired?"}
  Check -->|"no"| Reject["Reject; leave state unchanged"]
  Check -->|"yes"| Save["Create membership + consume token<br/>in one transaction"]
  Save --> Result["Return membership"]
```

### Infrastructure Changes

N/A.

### Interfaces

```text
POST /projects/:id/invitations      -> pending invitation (owner only)
POST /invitations/:token/accept     -> membership or safe rejection

createInvitation(project, email)   -> save token hash, then queue delivery
acceptInvitation(token, recipient) -> validate, then atomically consume + join
```

Never log raw tokens. Apply the existing request rate limit to creation; do not disclose another recipient's account details.

### Consequences

#### Repo Changes

Illustrative paths: `[M]` modified, `[A]` added, `[D]` deleted, `[R]` renamed. No files are removed or renamed. `service.ts` contains the largest edits.

```text
src/
├── invitations/
│   ├── [A] store.ts               persistence and transaction
│   ├── [A] service.ts             invitation policy
│   └── [A] service.spec.ts        public API with real test store
└── http/
    ├── [M] routes.ts              register invitation handlers
    ├── [A] invitations.ts         transport and authorization
    └── [A] invitations.spec.ts    application request scenarios
```

#### Testing

```mermaid
flowchart TD
  Invite["Owner creates invitation"] --> Saved["State: Pending invitation saved<br/>(even if email queue fails)"]
  Saved --> Accept["Recipient submits token"]
  Accept --> Eligible{"Intended recipient,<br/>unused & unexpired?"}
  Eligible -->|"no"| Reject["Reject; membership & token unchanged"]
  Eligible -->|"yes"| Tx["Consume token + add member"]
  Tx -->|"tx fails"| Rollback["Roll back membership & token"]
  Tx -->|"tx succeeds"| Member["Return active membership"]
```

```text
src/
├── http/
│   └── [A] invitations.spec.ts (application behavior)
│       └── [A] given a pending owner invitation
│           ├── [A] when the intended recipient accepts, then membership appears in JSON response
│           └── [A] when a wrong recipient or expired/used token is submitted, then it rejects without changing state
└── invitations/
    └── [A] service.spec.ts (public module behavior)
        ├── [A] given an email queue failure, when creating an invitation, then the saved invitation stays pending for retry
        └── [A] given a pending invitation (converged state)
            └── [A] when the database transaction fails during acceptance
                ├── [A] then membership changes roll back
                └── [A] then the invitation token remains unconsumed
```

Use BDD-style nested `given`/`when`/`then` scenarios in `src/http/invitations.spec.ts` and `src/invitations/service.spec.ts`. Reuse fixtures with a real test store.

#### Trade-offs

Email delivery can fail after persistence. Use existing queue retries and keep the invitation pending. Resend, cancellation, and bulk invitations are deferred.

## Phases

### Phase 1: Persist and consume invitations

- [ ] Add a unique token hash, recipient email, project ID, expiry, and consumed timestamp to invitation storage in `src/invitations/store.ts`; never log raw tokens.
- [ ] Implement transactional membership creation and token consumption in `src/invitations/service.ts`; reject expired, used, or wrong-recipient tokens without a membership change.
- [ ] Exercise `createInvitation` and `acceptInvitation` through the service public API with the real test store in `src/invitations/service.spec.ts`. Verify rejection leaves membership and token state unchanged, including a failed transaction.
- [ ] Validation
  - [ ] Run the service contract scenarios; use grouped fixtures and clear Arrange/Act/Assert blocks.
  - [ ] Run relevant lint and format checks.

### Phase 2: Expose and deliver invitations

- [ ] Add owner creation and recipient acceptance handlers in `src/http/invitations.ts` with safe error responses and creation rate limits.
- [ ] Queue delivery after persistence, retry transient mail failures, and expose the pending state to owners.
- [ ] In `src/http/invitations.spec.ts`, send an owner invitation, accept as its recipient, and read back membership. Verify wrong-recipient, expired, and used-token requests leave state unchanged. Verify an email failure keeps the saved invitation pending.
- [ ] Validation
  - [ ] Run the application acceptance/rejection scenarios, then the service integration scenarios listed above.
  - [ ] Run relevant lint and format checks. This example grants no commit or push permission.
  - [ ] If execution authorizes commits and expects CI, commit the changes and confirm CI is green for that commit.

## References

- EX-12 — sample product request.
