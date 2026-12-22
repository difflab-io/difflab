import { StorageKeyValidationError } from './errors.js'

// Constants -------------------------------------------------------------------
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SAFE_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

// Types -----------------------------------------------------------------------
/** Supported Difflab artifact kinds stored under local workspaces and remote object keys. */
export type StorageArtifactKind =
  'plan' | 'flow' | 'review' | 'explore' | 'blame' | 'rootcause' | 'batch'

/** Immutable UUID owner scope determining whether objects live under `users/` or `orgs/`. */
export type StorageOwnerScope =
  | { readonly kind: 'personal'; readonly userId: string }
  | { readonly kind: 'org'; readonly organizationId: string; readonly userId: string }

/** Input for constructing a canonical remote object key. */
export type BuildArtifactKeyInput = {
  readonly owner: StorageOwnerScope
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly kind: StorageArtifactKind
  readonly slug: string
  readonly relativePath: string
}

const KIND_DIR_MAP: Record<StorageArtifactKind, string> = {
  plan: 'plans',
  flow: 'flows',
  review: 'reviews',
  explore: 'explore',
  blame: 'blames',
  rootcause: 'rootcauses',
  batch: 'batches',
}

// API -------------------------------------------------------------------------
/** Map a `StorageArtifactKind` to its canonical `.difflab/` directory name. */
export function artifactKindToDir(kind: StorageArtifactKind): string {
  return KIND_DIR_MAP[kind]
}

/** Build a validated remote object key under `users/<userUuid>/...` or `orgs/<orgUuid>/.../users/<userUuid>/...`. */
export function buildArtifactObjectKey(input: BuildArtifactKeyInput): string {
  const workspaceKey = assertSafeSegment(input.workspaceKey, 'workspaceKey')
  const repoSlug = assertSafeSegment(input.repoSlug, 'repoSlug')
  const slug = assertSafeSegment(input.slug, 'slug')
  const relPath = assertSafeRelativePath(input.relativePath)
  const kindDir = artifactKindToDir(input.kind)

  if (input.owner.kind === 'personal') {
    const userId = assertUuid(input.owner.userId, 'userId')
    return `users/${userId}/workspaces/${workspaceKey}/repos/${repoSlug}/${kindDir}/${slug}/${relPath}`
  }

  const orgId = assertUuid(input.owner.organizationId, 'organizationId')
  const userId = assertUuid(input.owner.userId, 'userId')
  return `orgs/${orgId}/workspaces/${workspaceKey}/repos/${repoSlug}/users/${userId}/${kindDir}/${slug}/${relPath}`
}

/** Assert that `value` is a canonical UUID string (never a mutable handle or slug). */
export function assertUuid(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (!UUID_REGEX.test(trimmed)) {
    throw new StorageKeyValidationError(`${fieldName} must be an immutable UUID`)
  }
  return trimmed
}

/** Validate a relative artifact file path, rejecting traversal, leading slashes, and null bytes. */
export function assertSafeRelativePath(relativePath: string): string {
  if (!relativePath || relativePath.includes('\0') || relativePath.includes('\\')) {
    throw new StorageKeyValidationError(`Invalid artifact relative path: ${relativePath}`)
  }
  if (relativePath.startsWith('/') || relativePath.endsWith('/')) {
    throw new StorageKeyValidationError(
      `Artifact relative path must not have leading/trailing slashes: ${relativePath}`,
    )
  }
  const parts = relativePath.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || !SAFE_SEGMENT_REGEX.test(part)) {
      throw new StorageKeyValidationError(`Unsafe segment in artifact path: ${relativePath}`)
    }
  }
  return parts.join('/')
}

// Helpers ---------------------------------------------------------------------
function assertSafeSegment(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (!SAFE_SEGMENT_REGEX.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new StorageKeyValidationError(`Invalid ${fieldName}: ${value}`)
  }
  return trimmed
}
