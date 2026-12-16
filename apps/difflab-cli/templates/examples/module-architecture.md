# Webhook dispatcher: module architecture

## Overview

The webhook dispatcher module signs, queues, and delivers outbound HTTP webhooks for domain events. It owns payload signing, retry scheduling, and delivery attempt recording. It does not decide which domain events exist or manage customer endpoint CRUD.

## Usage

Construct a dispatcher with a signing store and call `dispatch` after committing a domain event:

```ts
const dispatcher = WebhookDispatcher.withOptions({ store, signer, httpClient })
await dispatcher.dispatch({
  id: 'evt_01J9...',
  type: 'invoice.paid',
  tenantId: 'ten_42',
  payload: { invoiceId: 'inv_99', amountCents: 4900 },
})
```

## Design

### Components and Responsibilities

```mermaid
flowchart LR
    subgraph Clients["Module clients"]
        Billing["Billing service"]
        Worker["Retry worker"]
    end

    subgraph Module["Webhook dispatcher (libs/webhooks)"]
        Router["Event router & subscription matcher"]
        Signer["HMAC-SHA256 payload signer"]
        Sender["HTTP sender & backoff scheduler"]
    end

    subgraph Deps["Callees and core deps"]
        Store["Delivery store (Kysely)"]
        HTTP["Outbound HTTP client (undici)"]
        Clock["System clock"]
    end

    Billing --> Router
    Worker --> Sender
    Router --> Store
    Router --> Sender
    Sender --> Signer
    Sender --> HTTP
    Sender --> Store
    Sender --> Clock
```

- `Billing service` emits committed domain events to `Router` without waiting on HTTP delivery.
- `Retry worker` polls due attempts from `Store` and invokes `Sender`.
- `Router` matches active tenant subscriptions and enqueues one durable attempt per endpoint.
- `Signer` computes timestamped `X-Webhook-Signature` headers from each endpoint secret.
- `Sender` posts signed payloads through `HTTP`, records status codes, and schedules exponential backoff retries on `5xx` or network timeouts.

### Data and Control Flow

```mermaid
sequenceDiagram
    participant Caller as Billing service
    participant Router as Event router
    participant Store as Delivery store
    participant Sender as HTTP sender
    participant Target as Customer endpoint

    Caller->>Router: dispatch(event)
    Router->>Store: Enqueue pending attempts per matching endpoint
    Sender->>Store: Claim due attempt
    Sender->>Target: POST signed JSON payload (10s timeout)
    Target-->>Sender: HTTP status
    alt 2xx response
        Sender->>Store: Mark delivered
    else 5xx or timeout
        Sender->>Store: Schedule next backoff retry (up to 5 attempts)
    else 4xx response
        Sender->>Store: Mark permanently failed
    end
```

### Interfaces and Contracts

```ts
export interface WebhookEvent {
  id: string
  type: string
  tenantId: string
  payload: Record<string, unknown>
}

export interface WebhookDispatcher {
  dispatch(event: WebhookEvent): Promise<DispatchResult>
  retryDue(limit: number): Promise<number>
}

export interface DispatchResult {
  enqueued: number
  skipped: number
}
```

Each `(event.id, subscription.id)` pair is unique in `Store` so duplicate `dispatch` calls remain idempotent. Endpoint secrets never appear in logs or persisted attempt rows.

## Implementation

- `libs/webhooks/dispatcher.ts`: public `WebhookDispatcher` factory and `dispatch` / `retryDue` orchestration.
- `libs/webhooks/signer.ts`: constant-time HMAC-SHA256 signing and header formatting (`t=<unix>,v1=<hex>`).
- `libs/webhooks/store.ts`: Kysely persistence for subscriptions and delivery attempts with `FOR UPDATE SKIP LOCKED` claim queries.

Dependencies point strictly inward from callers to `WebhookDispatcher` and outward to injected `Store`, `HTTP`, and `Clock` interfaces so unit tests run offline with deterministic timestamps.

## References

- [Webhook client API reference](api-reference.md)
- [Notification service architecture](design-service.md)
- [ADR: Durable event storage](adr-storage.md)
