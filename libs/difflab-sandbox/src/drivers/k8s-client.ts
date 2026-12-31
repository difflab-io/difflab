import { readFileSync } from 'node:fs'
import * as k8s from '@kubernetes/client-node'
import { SandboxRuntimeError } from '../errors.js'

// Constants -------------------------------------------------------------------
/** Default Kubernetes namespace used for Difflab sandbox workloads. */
export const DEFAULT_K8S_NAMESPACE = 'difflab-sandboxes'

/** Default non-root zero-SSH sandbox runner OCI image. */
export const DEFAULT_SANDBOX_IMAGE = 'ghcr.io/difflab-io/difflab-sandbox-runner:latest'

/** Numeric non-root UID matching `difflab-sandbox-runner` (`USER 10001:10001`). */
export const DEFAULT_SANDBOX_UID = 10001

/** Numeric non-root GID matching `difflab-sandbox-runner` (`USER 10001:10001`). */
export const DEFAULT_SANDBOX_GID = 10001

// API -------------------------------------------------------------------------
/** Sanitize an arbitrary identifier into a valid RFC-1123 Kubernetes resource name (<= 63 chars). */
export function sanitizeK8sName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
  return cleaned || 'difflab-sandbox'
}

/** Parse a `<namespace>/<name>` external sandbox reference, falling back to `defaultNs`. */
export function parseNamespacedRef(
  externalRef: string,
  defaultNs: string,
): { ns: string; name: string } {
  const idx = externalRef.indexOf('/')
  if (idx > 0) {
    return { ns: externalRef.slice(0, idx), name: externalRef.slice(idx + 1) }
  }
  return { ns: defaultNs, name: externalRef }
}

/** Return true if a Kubernetes API error indicates HTTP 404 Not Found. */
export function isK8sNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code =
    (error as { code?: unknown; statusCode?: unknown }).code ??
    (error as { statusCode?: unknown }).statusCode
  return code === 404 || (error instanceof Error && /\b404\b|not found/i.test(error.message))
}

/** Return true if a Kubernetes API error indicates HTTP 409 Already Exists. */
export function isK8sAlreadyExists(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code =
    (error as { code?: unknown; statusCode?: unknown }).code ??
    (error as { statusCode?: unknown }).statusCode
  return code === 409 || (error instanceof Error && /\b409\b|already exists/i.test(error.message))
}

/**
 * Construct a `@kubernetes/client-node` API client whose HTTP transport passes cluster CA and
 * optional client mTLS certs through Bun's native `fetch(..., { tls })` option.
 * Needed because `@kubernetes/client-node` v2 passes TLS CA via `undici` `dispatcher`, which Bun's
 * native `fetch` shim ignores inside in-cluster Kubernetes pods.
 */
export function createBunAwareK8sClient<T>(ApiCtor: new (config: k8s.Configuration) => T): T {
  const kc = new k8s.KubeConfig()
  kc.loadFromDefault()
  const cluster = kc.getCurrentCluster()
  if (!cluster) {
    throw new SandboxRuntimeError('No active Kubernetes cluster found in KubeConfig')
  }
  const user = kc.getCurrentUser()
  const tlsOptions: Record<string, unknown> = {
    rejectUnauthorized: cluster.skipTLSVerify !== true,
  }
  const ca = resolvePemBuffer(cluster.caFile, cluster.caData)
  if (ca) tlsOptions.ca = ca
  const cert = resolvePemBuffer(user?.certFile, user?.certData)
  if (cert) tlsOptions.cert = cert
  const key = resolvePemBuffer(user?.keyFile, user?.keyData)
  if (key) tlsOptions.key = key

  const httpApi: k8s.HttpLibrary = {
    send(request: k8s.RequestContext) {
      const fetchInit: RequestInit & { tls?: Record<string, unknown> } = {
        method: request.getHttpMethod().toString(),
        body: request.getBody() as BodyInit | undefined,
        headers: request.getHeaders(),
        signal: request.getSignal(),
        tls: tlsOptions,
      }
      const promise = fetch(request.getUrl(), fetchInit).then((resp) => {
        const headers: Record<string, string> = {}
        resp.headers.forEach((value, name) => {
          headers[name] = value
        })
        return new k8s.ResponseContext(resp.status, headers, {
          text: () => resp.text(),
          binary: async () => Buffer.from(await resp.arrayBuffer()),
        })
      })
      return wrapK8sObservable(promise)
    },
  }

  const config = k8s.createConfiguration({
    baseServer: new k8s.ServerConfiguration(cluster.server, {}),
    authMethods: { default: kc },
    httpApi,
  })
  return new ApiCtor(config)
}

// Helpers ---------------------------------------------------------------------
function wrapK8sObservable<T>(promise: Promise<T>): k8s.Observable<T> {
  return {
    toPromise: () => promise,
    pipe: <U>(callback: (value: T) => U | Promise<U>) => wrapK8sObservable(promise.then(callback)),
  } as unknown as k8s.Observable<T>
}

function resolvePemBuffer(filePath?: string, base64Data?: string): Buffer | undefined {
  if (base64Data) {
    return Buffer.from(base64Data, 'base64')
  }
  if (filePath) {
    return readFileSync(filePath)
  }
  return undefined
}
