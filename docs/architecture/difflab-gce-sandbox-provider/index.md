# Difflab GCE Sandbox Provider: software architecture

## Overview

`libs/difflab-gce-sandbox-provider` is Difflab's standalone Google Compute Engine provider package. It implements `SandboxProvider` from `libs/difflab-sandbox` over the GCE Compute Engine REST API and exposes an HMAC-SHA256 authenticated HTTP webhook handler (`createGceSandboxProviderHandler`) so `difflab-web` stays completely free of GCP SDK dependencies.

## Requirement

### Functional

- Provision or wake persistent per-user GCE VMs with configured machine type, disk size, zone, network tags, and idle auto-shutdown metadata.
- Propagate rotated `runnerToken`, `apiUrl`, `wsUrl`, merged `mise.toml`, and optional `fnox.toml` into GCE instance metadata on both initial creation and subsequent wakes of stopped VMs.
- Map GCE instance lifecycle states (`RUNNING`, `PROVISIONING`, `STAGING`, `TERMINATED`, `STOPPED`, `404`) cleanly to `ready`, `stopped`, or `missing`.
- Stop VMs on `release` without deleting persistent disks so developer state survives idle shutdown.

### Non-Functional

- Zero dependency on heavyweight GCP SDK bundles; uses standard `fetch` against Compute Engine REST v1 with GCE metadata server tokens or `GCP_ACCESS_TOKEN`.
- Constant-time HMAC-SHA256 verification on every webhook request via `createSandboxProviderHandler` from `libs/difflab-sandbox`.
- Minimal `@logtape/logtape` library logging via `createLibLogger(['difflab', 'gce-sandbox-provider'])`.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Web["apps/difflab-web<br/>(WebhookSandboxProvider)"] -->|"HMAC POST /acquire, GET /status/:id, POST /release"| Handler["createGceSandboxProviderHandler<br/>(src/server.ts)"]
  Handler --> SharedServer["createSandboxProviderHandler<br/>(libs/difflab-sandbox)"]
  SharedServer --> Provider["GceSandboxProvider<br/>(src/provider.ts)"]
  Provider --> Client["GceComputeClient<br/>(src/client.ts)"]
  Client --> GCE["GCE Compute Engine REST v1"]
```

- `src/errors.ts`: defines `DifflabGceSandboxProviderError` and typed API/configuration subclasses.
- `src/client.ts`: implements `GceComputeClient` for GCE access token resolution, VM inspection, creation, metadata rotation (`setMetadata`), start, and stop.
- `src/provider.ts`: implements `GceSandboxProvider` (`kind = 'gce'`, static `withOptions(...)` factory) conforming to `SandboxProvider`.
- `src/server.ts`: composes `GceSandboxProvider` with `createSandboxProviderHandler` and exposes an executable HTTP server helper for Cloud Run or self-hosted deployments.
- `src/index.ts`: pure re-exports of the public API.

### Data and Control Flow

1. `difflab-web` signs a `ProviderAcquireInput` JSON payload with `DIFFLAB_SANDBOX_WEBHOOK_SECRET` and sends `POST /acquire`.
2. `createGceSandboxProviderHandler` verifies `x-difflab-signature` in constant time and delegates to `GceSandboxProvider.acquire`.
3. `GceComputeClient` checks whether `instanceName` exists in the configured project and zone; if missing it creates a new VM with runner startup metadata, and if stopped it updates metadata with the rotated `runnerToken` and calls `:start`.
4. The provider returns `{ externalId, instanceName, status }` so `difflab-web` tracks the sandbox while the VM's `difflab sandbox up --env remote` daemon opens its outbound WebSocket.

### Interfaces and Contracts

```ts
export class GceSandboxProvider implements SandboxProvider {
  readonly kind = 'gce' as const
  static withOptions(options: GceSandboxProviderOptions): GceSandboxProvider
  acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult>
  status(externalId: string): Promise<'ready' | 'stopped' | 'missing'>
  release(externalId: string): Promise<void>
}
export function createGceSandboxProviderHandler(
  env?: NodeJS.ProcessEnv,
): (request: Request) => Promise<Response>
```

## Implementation

### Metadata Rotation Without Disk Recreation

When an existing VM is stopped after idle timeout, `GceComputeClient.ensureRunningVm` reads the current `metadata.fingerprint`, replaces only the Difflab runner keys (`difflab-runner-token`, `difflab-api-url`, `difflab-ws-url`, `difflab-mise-toml`, `difflab-fnox-toml`, `difflab-idle-shutdown-minutes`), submits `setMetadata`, and calls `instances.start` so the persistent home disk remains intact.

## References

- Shared sandbox library: [../difflab-sandbox/index.md](../difflab-sandbox/index.md)
- ADR 0008: [../../../adr/0008-sandbox-runner-daemon/ADR.md](../../../adr/0008-sandbox-runner-daemon/ADR.md)
