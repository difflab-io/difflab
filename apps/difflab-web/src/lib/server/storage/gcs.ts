import { Storage } from '@google-cloud/storage'
import type { GcsStorageConfig } from 'difflab-config'
import type { ObjectStorageAdapter, PresignedUrlResult } from './adapter.js'

// Constants -------------------------------------------------------------------
const DEFAULT_TTL_SECONDS = 300

// API -------------------------------------------------------------------------
/** Create a Google Cloud Storage `ObjectStorageAdapter` using V4 signed URLs for SaaS `difflab.io`. */
export function createGcsStorageAdapter(config: GcsStorageConfig): ObjectStorageAdapter {
  const storage = new Storage({
    projectId: config.projectId,
    ...(config.clientEmail && config.privateKey
      ? {
          credentials: {
            client_email: config.clientEmail,
            private_key: config.privateKey,
          },
        }
      : {}),
  })
  const bucket = storage.bucket(config.bucket)

  return {
    provider: 'gcs',

    async presignPut(input): Promise<PresignedUrlResult> {
      const ttl = input.ttlSeconds ?? DEFAULT_TTL_SECONDS
      const expiresMs = Date.now() + ttl * 1000
      const [url] = await bucket.file(input.key).getSignedUrl({
        version: 'v4',
        action: 'write',
        expires: expiresMs,
        contentType: input.contentType,
      })
      return {
        url,
        method: 'PUT',
        headers: { 'content-type': input.contentType },
        expiresAt: new Date(expiresMs).toISOString(),
      }
    },

    async presignGet(input): Promise<PresignedUrlResult> {
      const ttl = input.ttlSeconds ?? DEFAULT_TTL_SECONDS
      const expiresMs = Date.now() + ttl * 1000
      const [url] = await bucket.file(input.key).getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: expiresMs,
      })
      return {
        url,
        method: 'GET',
        headers: {},
        expiresAt: new Date(expiresMs).toISOString(),
      }
    },

    async headObject(key): Promise<{ sizeBytes: number; etag?: string } | null> {
      const file = bucket.file(key)
      const [exists] = await file.exists()
      if (!exists) return null
      const [meta] = await file.getMetadata()
      return {
        sizeBytes: Number(meta.size ?? 0),
        etag: typeof meta.etag === 'string' ? meta.etag : undefined,
      }
    },

    async getObjectText(key): Promise<string | null> {
      const file = bucket.file(key)
      const [exists] = await file.exists()
      if (!exists) return null
      const [buffer] = await file.download()
      return buffer.toString('utf8')
    },

    async copyObject(sourceKey, targetKey): Promise<void> {
      await bucket.file(sourceKey).copy(bucket.file(targetKey))
    },

    async deleteObject(key): Promise<void> {
      await bucket.file(key).delete({ ignoreNotFound: true })
    },
  }
}
