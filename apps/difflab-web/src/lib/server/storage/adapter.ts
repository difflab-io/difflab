import type { ArtifactStorageConfig } from 'difflab-config'

// Types -----------------------------------------------------------------------
/** Short-lived presigned upload or download URL returned to CLI clients. */
export type PresignedUrlResult = {
  readonly url: string
  readonly method: 'PUT' | 'GET'
  readonly headers: Record<string, string>
  readonly expiresAt: string
}

/** Pluggable object storage adapter for self-hosted S3-compatible storage and SaaS GCS. */
export interface ObjectStorageAdapter {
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
/** Lazily construct the configured `ObjectStorageAdapter` (`null` when `provider === 'none'`). */
export async function createObjectStorageAdapter(
  storage: ArtifactStorageConfig,
): Promise<ObjectStorageAdapter | null> {
  if (storage.provider === 'none') return null
  if (storage.provider === 's3') {
    const { createS3StorageAdapter } = await import('./s3.js')
    return createS3StorageAdapter(storage.s3)
  }
  const { createGcsStorageAdapter } = await import('./gcs.js')
  return createGcsStorageAdapter(storage.gcs)
}
