import type { ArtifactStorageConfig } from 'difflab-config'
import {
  buildArtifactObjectKey,
  type BuildArtifactKeyInput,
  type StorageOwnerScope,
} from './keys.js'

export type { BuildArtifactKeyInput, StorageOwnerScope }

// Types -----------------------------------------------------------------------
/** Short-lived presigned upload or download URL returned to CLI clients. */
export type PresignedUrlResult = {
  readonly url: string
  readonly method: 'PUT' | 'GET'
  readonly headers: Record<string, string>
  readonly expiresAt: string
}

/** Remote blob storage contract backed by S3-compatible storage (self-hosted) or GCS (SaaS). */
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

// API -------------------------------------------------------------------------
/** Lazily open the configured `RemoteStore` (`null` when `storage.provider === 'none'`). */
export async function openRemoteStore(storage: ArtifactStorageConfig): Promise<RemoteStore | null> {
  if (storage.provider === 'none') return null
  if (storage.provider === 's3') {
    const { createS3RemoteStore } = await import('./s3.js')
    return createS3RemoteStore(storage.s3)
  }
  const { createGcsRemoteStore } = await import('./gcs.js')
  return createGcsRemoteStore(storage.gcs)
}

/** Remote object storage entry point (`difflab-storage/remote`). */
export const remoteStore = {
  open: openRemoteStore,
  buildKey: buildArtifactObjectKey,
} as const
