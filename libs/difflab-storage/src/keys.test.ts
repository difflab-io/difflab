import { describe, expect, it } from 'bun:test'
import { StorageKeyValidationError } from './errors.js'
import { artifactKindToDir, assertSafeRelativePath, buildArtifactObjectKey } from './keys.js'

// Tests -----------------------------------------------------------------------
describe('difflab-storage key contracts', () => {
  const userId = '11111111-1111-4111-8111-111111111111'
  const orgId = '22222222-2222-4222-8222-222222222222'

  describe('given a personal owner scope', () => {
    it('then builds a canonical users/<uuid>/... object key', () => {
      expect(
        buildArtifactObjectKey({
          owner: { kind: 'personal', userId },
          workspaceKey: 'DIFFLAB',
          repoSlug: 'difflab-io--difflab',
          kind: 'flow',
          slug: '261213-autospec-demo',
          relativePath: 'FLOW.md',
        }),
      ).toBe(
        `users/${userId}/workspaces/DIFFLAB/repos/difflab-io--difflab/flows/261213-autospec-demo/FLOW.md`,
      )
    })
  })

  describe('given an organization owner scope', () => {
    it('then builds a canonical orgs/<orgUuid>/.../users/<userUuid>/... object key', () => {
      expect(
        buildArtifactObjectKey({
          owner: { kind: 'org', organizationId: orgId, userId },
          workspaceKey: 'CVO',
          repoSlug: 'cloudvoyant--difflab',
          kind: 'blame',
          slug: '261213-bug',
          relativePath: 'BLAME.md',
        }),
      ).toBe(
        `orgs/${orgId}/workspaces/CVO/repos/cloudvoyant--difflab/users/${userId}/blames/261213-bug/BLAME.md`,
      )
    })
  })

  describe('given unsafe path inputs', () => {
    it('then rejects traversal segments, leading slashes, and backslashes', () => {
      expect(() => assertSafeRelativePath('../secret')).toThrow(StorageKeyValidationError)
      expect(() => assertSafeRelativePath('/abs/file.md')).toThrow(StorageKeyValidationError)
      expect(() => assertSafeRelativePath('a\\b.md')).toThrow(StorageKeyValidationError)
      expect(artifactKindToDir('rootcause')).toBe('rootcauses')
    })
  })
})
