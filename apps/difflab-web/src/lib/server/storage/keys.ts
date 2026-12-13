import { WorkspaceValidationError, type ArtifactKind } from 'difflab-db'

// Constants -------------------------------------------------------------------
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SAFE_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const KIND_DIR_MAP: Record<ArtifactKind, string> = {
  plan: 'plans',
  flow: 'flows',
  review: 'reviews',
  explore: 'explore',
  blame: 'blames',
  rootcause: 'rootcauses',
}

// Types -----------------------------------------------------------------------
/** Immutable UUID owner scope determining whether objects live under `users/` or `orgs/`. */
export type StorageOwnerScope =
  | { readonly kind: 'personal'; readonly userId: string }
  | { readonly kind: 'org'; readonly organizationId: string; readonly userId: string }

/** Input for constructing a canonical remote object key. */
export type BuildArtifactKeyInput = {
  readonly owner: StorageOwnerScope
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly kind: ArtifactKind
  readonly slug: string
  readonly relativePath: string
}

// API -------------------------------------------------------------------------
/** Map an `ArtifactKind` to its canonical `.difflab/` directory name. */
export function artifactKindToDir(kind: ArtifactKind): string {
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
    throw new WorkspaceValidationError(`${fieldName} must be an immutable UUID`)
  }
  return trimmed
}

/** Validate a relative artifact file path, rejecting traversal, leading slashes, and null bytes. */
export function assertSafeRelativePath(relativePath: string): string {
  if (!relativePath || relativePath.includes('\0') || relativePath.includes('\\')) {
    throw new WorkspaceValidationError(`Invalid artifact relative path: ${relativePath}`)
  }
  if (relativePath.startsWith('/') || relativePath.endsWith('/')) {
    throw new WorkspaceValidationError(
      `Artifact relative path must not have leading/trailing slashes: ${relativePath}`,
    )
  }
  const parts = relativePath.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || !SAFE_SEGMENT_REGEX.test(part)) {
      throw new WorkspaceValidationError(`Unsafe segment in artifact path: ${relativePath}`)
    }
  }
  return parts.join('/')
}

// Helpers ---------------------------------------------------------------------
function assertSafeSegment(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (!SAFE_SEGMENT_REGEX.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new WorkspaceValidationError(`Invalid ${fieldName}: ${value}`)
  }
  return trimmed
}
