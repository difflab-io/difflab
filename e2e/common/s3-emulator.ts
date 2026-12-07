import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

// Types -----------------------------------------------------------------------
/** Handle for a running in-process Bun HTTP S3-compatible emulator. */
export type RunningS3Emulator = {
  readonly endpoint: string
  readonly bucket: string
  readonly storeDir: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly region: string
  stop: () => Promise<void>
}

// API -------------------------------------------------------------------------
/** Start a lightweight in-process path-style S3-compatible HTTP server backed by `storeDir`. */
export async function startS3Emulator(options: {
  storeDir: string
  bucket?: string
}): Promise<RunningS3Emulator> {
  const bucket = options.bucket ?? 'difflab-e2e'
  const storeDir = resolve(options.storeDir)
  await mkdir(storeDir, { recursive: true })

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const segments = url.pathname
        .replace(/^\/+/, '')
        .split('/')
        .map((seg) => decodeURIComponent(seg))
      const reqBucket = segments[0]
      const key = segments.slice(1).join('/')

      if (reqBucket !== bucket) {
        return new Response('<Error><Code>NoSuchBucket</Code></Error>', {
          status: 404,
          headers: { 'content-type': 'application/xml' },
        })
      }
      if (!key) {
        return new Response('<ListBucketResult></ListBucketResult>', {
          status: 200,
          headers: { 'content-type': 'application/xml' },
        })
      }

      const filePath = resolveSafePath(storeDir, key)
      if (!filePath) {
        return new Response('<Error><Code>InvalidArgument</Code></Error>', {
          status: 400,
          headers: { 'content-type': 'application/xml' },
        })
      }

      if (request.method === 'PUT') {
        const copySource = request.headers.get('x-amz-copy-source')
        if (copySource) {
          const decodedSource = decodeURIComponent(copySource.replace(/^\/+/, ''))
          const sourcePrefix = `${bucket}/`
          if (!decodedSource.startsWith(sourcePrefix)) {
            return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
          }
          const sourceKey = decodedSource.slice(sourcePrefix.length)
          const sourcePath = resolveSafePath(storeDir, sourceKey)
          if (!sourcePath) {
            return new Response('<Error><Code>InvalidArgument</Code></Error>', { status: 400 })
          }
          try {
            await mkdir(dirname(filePath), { recursive: true })
            await copyFile(sourcePath, filePath)
            const bytes = await readFile(filePath)
            const etag = `"${createHash('md5').update(bytes).digest('hex')}"`
            return new Response(`<CopyObjectResult><ETag>${etag}</ETag></CopyObjectResult>`, {
              status: 200,
              headers: { 'content-type': 'application/xml', etag },
            })
          } catch {
            return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
          }
        }

        const bytes = Buffer.from(await request.arrayBuffer())
        await mkdir(dirname(filePath), { recursive: true })
        await writeFile(filePath, bytes)
        const etag = `"${createHash('md5').update(bytes).digest('hex')}"`
        return new Response(null, { status: 200, headers: { etag } })
      }

      if (request.method === 'HEAD') {
        try {
          const info = await stat(filePath)
          const bytes = await readFile(filePath)
          const etag = `"${createHash('md5').update(bytes).digest('hex')}"`
          return new Response(null, {
            status: 200,
            headers: {
              'content-length': String(info.size),
              etag,
            },
          })
        } catch {
          return new Response(null, { status: 404 })
        }
      }

      if (request.method === 'GET') {
        try {
          const bytes = await readFile(filePath)
          const etag = `"${createHash('md5').update(bytes).digest('hex')}"`
          return new Response(bytes, {
            status: 200,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'content-length': String(bytes.byteLength),
              etag,
            },
          })
        } catch {
          return new Response('<Error><Code>NoSuchKey</Code></Error>', {
            status: 404,
            headers: { 'content-type': 'application/xml' },
          })
        }
      }

      if (request.method === 'DELETE') {
        await rm(filePath, { force: true })
        return new Response(null, { status: 204 })
      }

      return new Response('Method Not Allowed', { status: 405 })
    },
  })

  return {
    endpoint: `http://127.0.0.1:${server.port}`,
    bucket,
    storeDir,
    accessKeyId: 'difflab-e2e-key',
    secretAccessKey: 'difflab-e2e-secret',
    region: 'us-east-1',
    async stop() {
      server.stop(true)
    },
  }
}

// Helpers ---------------------------------------------------------------------
function resolveSafePath(rootDir: string, key: string): string | null {
  const full = resolve(rootDir, key)
  if (!full.startsWith(`${rootDir}/`) && full !== rootDir) return null
  return full
}
