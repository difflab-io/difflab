import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { S3StorageConfig } from 'difflab-config'
import type { ObjectStorageAdapter, PresignedUrlResult } from './adapter.js'

// Constants -------------------------------------------------------------------
const DEFAULT_TTL_SECONDS = 300

// API -------------------------------------------------------------------------
/** Create an S3-compatible `ObjectStorageAdapter` supporting AWS S3, MinIO, RustFS, R2, and local emulation. */
export function createS3StorageAdapter(config: S3StorageConfig): ObjectStorageAdapter {
  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  })

  return {
    provider: 's3',

    async presignPut(input): Promise<PresignedUrlResult> {
      const ttl = input.ttlSeconds ?? DEFAULT_TTL_SECONDS
      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: input.key,
        ContentType: input.contentType,
        ContentLength: input.contentLength,
      })
      const url = await getSignedUrl(client, command, { expiresIn: ttl })
      return {
        url,
        method: 'PUT',
        headers: { 'content-type': input.contentType },
        expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      }
    },

    async presignGet(input): Promise<PresignedUrlResult> {
      const ttl = input.ttlSeconds ?? DEFAULT_TTL_SECONDS
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: input.key,
      })
      const url = await getSignedUrl(client, command, { expiresIn: ttl })
      return {
        url,
        method: 'GET',
        headers: {},
        expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      }
    },

    async headObject(key): Promise<{ sizeBytes: number; etag?: string } | null> {
      try {
        const res = await client.send(
          new HeadObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        )
        return {
          sizeBytes: res.ContentLength ?? 0,
          etag: res.ETag,
        }
      } catch (error) {
        if (isNotFoundError(error)) return null
        throw error
      }
    },

    async getObjectText(key): Promise<string | null> {
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        )
        if (!res.Body) return null
        return await res.Body.transformToString('utf8')
      } catch (error) {
        if (isNotFoundError(error)) return null
        throw error
      }
    },

    async copyObject(sourceKey, targetKey): Promise<void> {
      const encodedSource = `${config.bucket}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`
      await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: encodedSource,
          Key: targetKey,
        }),
      )
    },

    async deleteObject(key): Promise<void> {
      await client.send(
        new DeleteObjectCommand({
          Bucket: config.bucket,
          Key: key,
        }),
      )
    },
  }
}

// Helpers ---------------------------------------------------------------------
function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } }
  return (
    candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchKey'
  )
}
