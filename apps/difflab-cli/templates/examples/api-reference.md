# Webhook client: API reference

Typed TypeScript SDK and CLI reference for signing, dispatching, and inspecting outbound webhooks. SDK methods throw typed `WebhookError` subclasses on failure, and CLI commands exit `0` on success and non-zero on error.

```ts
import { WebhookClient, verifySignature } from '@acme/webhooks'
```

## Quick index

- Dispatching: [`client.dispatch`](#clientdispatch), [`client.retryDue`](#clientretrydue)
- Verification: [`verifySignature`](#verifysignature)
- CLI: [`webhooks test`](#webhooks-test)
- [Shared types and schemas](#shared-types-and-schemas)

---

## Dispatching

### `client.dispatch`

Enqueue signed webhook deliveries for every active subscription matching the event tenant and type.

```ts
client.dispatch(event: WebhookEvent, options?: DispatchOptions): Promise<DispatchResult>
```

| Parameter | Type | Required / Default | Description |
| --- | --- | --- | --- |
| `event` | `WebhookEvent` | Required | Committed domain event to deliver. |
| `options.idempotencyKey` | `string` | `event.id` | Deduplication key preventing duplicate delivery attempts across retries. |
| `options.dryRun` | `boolean` | `false` | Evaluate matching subscriptions without writing attempts or sending HTTP requests. |

Returns:

- `Promise<DispatchResult>` with `enqueued` and `skipped` subscription counts.

Example:

```ts
const result = await client.dispatch({
  id: 'evt_01J9K2',
  type: 'invoice.paid',
  tenantId: 'ten_42',
  payload: { invoiceId: 'inv_99', amountCents: 4900 },
})
// { enqueued: 2, skipped: 0 }
```

Errors:

- `WebhookValidationError`: Thrown if `event.id`, `event.type`, or `event.tenantId` is empty.
- `WebhookStoreError`: Thrown if the delivery store cannot persist the pending attempt batch.

### `client.retryDue`

Claim and deliver up to `limit` pending or backoff-due webhook attempts.

```ts
client.retryDue(limit?: number): Promise<number>
```

| Parameter | Type     | Default | Description                                           |
| --------- | -------- | ------- | ----------------------------------------------------- |
| `limit`   | `number` | `50`    | Maximum attempts claimed in one batch (`1` to `500`). |

Returns:

- `Promise<number>` count of processed attempts (both succeeded and rescheduled).

Errors:

- `RangeError`: Thrown if `limit` is below `1` or above `500`.

---

## Verification

### `verifySignature`

Validate an incoming `X-Webhook-Signature` header against the raw request body using constant-time HMAC-SHA256 comparison.

```ts
verifySignature(rawBody: string | Uint8Array, header: string, secret: string, toleranceSeconds?: number): boolean
```

| Parameter | Type | Required / Default | Description |
| --- | --- | --- | --- |
| `rawBody` | `string \| Uint8Array` | Required | Unparsed request body bytes. |
| `header` | `string` | Required | Raw `X-Webhook-Signature` header (`t=<unix>,v1=<hex>`). |
| `secret` | `string` | Required | Endpoint signing secret. |
| `toleranceSeconds` | `number` | `300` | Maximum allowed timestamp skew in seconds. |

Returns:

- `true` when the signature matches and falls within `toleranceSeconds`, otherwise `false`.

---

## CLI

### `webhooks test`

Send a signed sample event to a local or staging endpoint and print the response status.

```sh
webhooks test <event-type> --url <endpoint> [--secret <value>] [--timeout <ms>]
```

| Argument / Flag | Type | Required / Default | Description |
| --- | --- | --- | --- |
| `<event-type>` | `string` | Required | Sample event type (for example `invoice.paid`). |
| `--url` | `string` | Required | Target HTTP or HTTPS URL. |
| `--secret` | `string` | `WEBHOOK_SECRET` env | Signing secret used for `X-Webhook-Signature`. |
| `--timeout` | `number` | `10000` | Request timeout in milliseconds. |

Example:

```console
$ webhooks test invoice.paid --url http://127.0.0.1:4000/hooks
POST http://127.0.0.1:4000/hooks -> 200 OK (42ms)
```

Errors:

- Exits `1` if `--url` is unreachable, times out, or returns a non-`2xx` status.

---

## Shared types and schemas

### `WebhookEvent`

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Stable unique event identifier used as the default deduplication key. |
| `type` | `string` | Yes | Dot-delimited event name matched against subscription filters. |
| `tenantId` | `string` | Yes | Owning tenant identifier. |
| `payload` | `Record<string, unknown>` | Yes | JSON-serializable event body. |

### `DispatchResult`

| Field      | Type     | Description                                           |
| ---------- | -------- | ----------------------------------------------------- |
| `enqueued` | `number` | Count of matching subscriptions queued for delivery.  |
| `skipped`  | `number` | Count of duplicate or inactive subscriptions skipped. |

## References

- [Webhook dispatcher module architecture](module-architecture.md)
- [ADR: Durable event storage](adr-storage.md)
