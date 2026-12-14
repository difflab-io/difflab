# Difflab Storage: software architecture

## Overview

`libs/difflab-storage` owns Difflab's artifact storage boundary: canonical UUID-scoped object key construction (`keys.ts`), pluggable S3-compatible and Google Cloud Storage adapters (`adapter.ts`, `s3.ts`, `gcs.ts`), and the local filesystem artifact reader (`local-fs.ts`) used in offline/local mode. Database indexing and HTTP authorization remain in `libs/difflab-db` and `apps/difflab-web`.

## Requirement

### Functional

- Callers construct validated, traversal-safe remote object keys under `users/<userUuid>/...` (personal) and `orgs/<orgUuid>/.../users/<userUuid>/...` (organization).
- Callers obtain an `ObjectStorageAdapter` (`s3`, `gcs`, or `null` for `none`) from a single provider-agnostic `ArtifactStorageConfig`.
- Local mode callers list and read `.difflab/` plans, flows, reviews, explores, blames, and rootcauses directly from `$DIFFLAB_HOME/workspaces/` without cloud object storage.

### Non-Functional

- Cloud provider SDKs (`@aws-sdk/client-s3`, `@google-cloud/storage`) load lazily inside `createObjectStorageAdapter` so local mode incurs zero cloud SDK overhead.
- Path and UUID validation reject traversal segments (`..`), null bytes, backslashes, and non-UUID owner identifiers before any storage operation executes.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Web["apps/difflab-web<br/>(runtime, sync, artifacts, metrics)"] --> Index["difflab-storage<br/>(src/index.ts)"]
  Index --> Adapter["ObjectStorageAdapter<br/>(src/adapter.ts)"]
  Adapter -->|"provider=s3"| S3["createS3StorageAdapter<br/>(src/s3.ts)"]
  Adapter -->|"provider=gcs"| GCS["createGcsStorageAdapter<br/>(src/gcs.ts)"]
  Index --> Keys["buildArtifactObjectKey<br/>(src/keys.ts)"]
  Index --> LocalFS["listLocalWorkspaceArtifacts / readLocalArtifactDetail<br/>(src/local-fs.ts)"]
```

- `src/adapter.ts` defines `ObjectStorageAdapter`, `PresignedUrlResult`, and lazy factory `createObjectStorageAdapter`.
- `src/s3.ts` implements `createS3StorageAdapter` for AWS S3, MinIO, RustFS, and Cloudflare R2.
- `src/gcs.ts` implements `createGcsStorageAdapter` with V4 signed URLs for Google Cloud Storage.
- `src/keys.ts` validates UUIDs and relative paths and builds canonical object keys (`buildArtifactObjectKey`, `artifactKindToDir`, `assertUuid`, `assertSafeRelativePath`).
- `src/local-fs.ts` reads local `$DIFFLAB_HOME/workspaces/` artifact summaries and file details (`listLocalWorkspaceArtifacts`, `readLocalArtifactDetail`).
- `src/index.ts` re-exports the public API without implementation code.

### Interfaces and Contracts

```ts
export interface ObjectStorageAdapter {
  readonly provider: 's3' | 'gcs'
  presignPut(input: { key: string; contentType: string; contentLength: number; ttlSeconds?: number }): Promise<PresignedUrlResult>
  presignGet(input: { key: string; ttlSeconds?: number }): Promise<PresignedUrlResult>
  headObject(key: string): Promise<{ sizeBytes: number; etag?: string } | null>
  getObjectText(key: string): Promise<string | null>
  copyObject(sourceKey: string, targetKey: string): Promise<void>
  deleteObject(key: string): Promise<void>
}

export function createObjectStorageAdapter(storage: ArtifactStorageConfig): Promise<ObjectStorageAdapter | null>
export function buildArtifactObjectKey(input: BuildArtifactKeyInput): string
export function listLocalWorkspaceArtifacts(workspacesDir: string, options?: ...): Promise<LocalArtifactSummary[]>
export function readLocalArtifactDetail(workspacesDir: string, input: ...): Promise<LocalArtifactFile[] | null>
```

## References

- Sync & object storage ADR: [../../adr/0003-namespaces-object-storage-and-sync/ADR.md](../../adr/0003-namespaces-object-storage-and-sync/ADR.md)
- Configuration contract: [../difflab-config/index.md](../difflab-config/index.md)
- Sync architecture: [../sync/index.md](../sync/index.md)
