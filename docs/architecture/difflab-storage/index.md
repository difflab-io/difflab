# Difflab Storage: software architecture

## Overview

`libs/difflab-storage` separates Difflab's two distinct artifact storage surfaces behind explicit subpath APIs: `localStore` (`difflab-storage/local`) for reading local `$DIFFLAB_HOME/workspaces/` artifact directories offline, and `remoteStore` (`difflab-storage/remote`) for cloud S3-compatible and Google Cloud Storage blob operations plus canonical UUID-scoped object keys (`difflab-storage/keys`). Database indexing and HTTP authorization remain in `libs/difflab-db` and `apps/difflab-web`.

## Requirement

### Functional

- Callers in local mode use `localStore.open(workspacesRoot)` to list and read plans, flows, batches, reviews, explores, blames, and rootcauses from `$DIFFLAB_HOME/workspaces/` without touching cloud storage concepts or SDKs.
- Callers in cloud/hosted mode use `remoteStore.open(config.storage)` (`s3`, `gcs`, or `null` for `none`) and `remoteStore.buildKey(...)` to presign, head, read, copy, and delete remote objects under validated `users/<userUuid>/...` or `orgs/<orgUuid>/.../users/<userUuid>/...` prefixes.

### Non-Functional

- `difflab-storage/local` has zero imports of `@aws-sdk/*` or `@google-cloud/storage`; cloud SDKs load lazily inside `remoteStore.open(...)`.
- Path and UUID validation reject traversal segments (`..`), null bytes, backslashes, and non-UUID owner identifiers before any storage operation executes.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  WebLocal["Local Mode Callers"] --> Local["difflab-storage/local<br/>localStore / LocalStore"]
  WebRemote["Cloud Mode Callers"] --> Remote["difflab-storage/remote<br/>remoteStore / RemoteStore"]
  Remote -->|"provider=s3"| S3["createS3RemoteStore<br/>(src/s3.ts)"]
  Remote -->|"provider=gcs"| GCS["createGcsRemoteStore<br/>(src/gcs.ts)"]
  Local --> Keys["difflab-storage/keys<br/>(src/keys.ts)"]
  Remote --> Keys
```

- `src/local-store.ts` (`difflab-storage/local`) defines `LocalStore` and `localStore.open(workspacesRoot)` for scanning, streaming (`iterateArtifacts`), and reading local workspace artifact directories.
- `src/remote-store.ts` (`difflab-storage/remote`) defines `RemoteStore`, `PresignedUrlResult`, `openRemoteStore`, and `remoteStore` (`open`, `buildKey`).
- `src/s3.ts` implements `createS3RemoteStore` for AWS S3, Apache-2.0 VersityGW, and Cloudflare R2.
- `src/gcs.ts` implements `createGcsRemoteStore` with V4 signed URLs for Google Cloud Storage.
- `src/keys.ts` (`difflab-storage/keys`) validates UUIDs and relative paths (throwing `StorageKeyValidationError`) and builds canonical object keys (`buildArtifactObjectKey`, `artifactKindToDir`, `assertUuid`, `assertSafeRelativePath`).
- `src/errors.ts` defines `DifflabStorageError` and `StorageKeyValidationError`.
- `src/index.ts` re-exports the public `localStore`, `remoteStore`, error types, and key helpers without implementation code.

### Interfaces and Contracts

```ts
// difflab-storage/local
export class LocalStore {
  static open(workspacesRoot: string): LocalStore
  listWorkspaceKeys(): Promise<string[]>
  iterateArtifacts(filter?: LocalArtifactIterateFilter): AsyncGenerator<LocalArtifactDetail>
  listArtifacts(workspaceKey: string, filter?: LocalArtifactFilter): Promise<LocalArtifactSummary[]>
  readArtifact(
    workspaceKey: string,
    kind: StorageArtifactKind,
    repoSlug: string,
    slug: string,
    includeFiles?: readonly string[],
  ): Promise<LocalArtifactDetail | null>
}
export const localStore: {
  readonly open: (workspacesRoot: string) => LocalStore
  readonly parseMarkdownMeta: (
    content: string,
    fallbackTitle: string,
  ) => { title: string; status: string | null }
}

// difflab-storage/remote
export interface RemoteStore {
  readonly provider: 's3' | 'gcs'
  presignPut(input: {
    key: string
    contentType: string
    contentLength: number
    ttlSeconds?: number
  }): Promise<PresignedUrlResult>
  presignGet(input: { key: string; ttlSeconds?: number }): Promise<PresignedUrlResult>
  headObject(key: string): Promise<{ sizeBytes: number; etag?: string } | null>
  getObjectText(key: string): Promise<string | null>
  copyObject(sourceKey: string, targetKey: string): Promise<void>
  deleteObject(key: string): Promise<void>
}
export const remoteStore: {
  readonly open: (storage: ArtifactStorageConfig) => Promise<RemoteStore | null>
  readonly buildKey: (input: BuildArtifactKeyInput) => string
}
```

## References

- Sync & object storage ADR: [../../adr/0003-namespaces-object-storage-and-sync/ADR.md](../../adr/0003-namespaces-object-storage-and-sync/ADR.md)
- Configuration contract: [../difflab-config/index.md](../difflab-config/index.md)
- Sync architecture: [../sync/index.md](../sync/index.md)
