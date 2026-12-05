import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { DatabaseConfig } from '../db.js'
import { DifflabDbError, WorkspaceValidationError } from '../errors.js'
import {
  ArtifactModel,
  parseArtifactManifest,
  validateOrganizationId,
  WorkspaceModel,
  type ArtifactFileEntry,
  type ArtifactKind,
  type ArtifactRecord,
  type ArtifactRow,
  type DifflabDatabase,
} from '../schema/index.js'

// Types -----------------------------------------------------------------------
/** Filter criteria for listing indexed workspace artifacts. */
export type ListArtifactsFilter = {
  readonly organizationId: string
  readonly workspaceKey: string
  readonly kind?: ArtifactKind
  readonly repoSlug?: string
  readonly createdByUserId?: string
  readonly status?: string
  readonly query?: string
}

/** Input for upserting an artifact index row after presigned object uploads are verified. */
export type UpsertArtifactInput = {
  readonly organizationId: string
  readonly workspaceId: string
  readonly workspaceKey: string
  readonly repoSlug: string
  readonly kind: ArtifactKind
  readonly slug: string
  readonly title: string
  readonly status: string | null
  readonly createdByUserId: string
  readonly updatedByUserId: string | null
  readonly files: ArtifactFileEntry[]
}

// API -------------------------------------------------------------------------
/** Create cloud PostgreSQL `artifacts` metadata index queries. */
export function createArtifactQueries(
  db: Kysely<DifflabDatabase>,
  dialect: DatabaseConfig['dialect'],
) {
  const assertCloudDialect = () => {
    if (dialect !== 'postgres') {
      throw new DifflabDbError('Artifact index queries require a PostgreSQL database')
    }
  }

  return {
    async listArtifacts(filter: ListArtifactsFilter): Promise<ArtifactRecord[]> {
      assertCloudDialect()
      const organizationId = validateOrganizationId(filter.organizationId)
      const workspaceKey = WorkspaceModel.validateKey(filter.workspaceKey)

      let q = db
        .selectFrom('artifacts')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('workspaceKey', '=', workspaceKey)

      if (filter.kind) {
        q = q.where('kind', '=', filter.kind)
      }
      if (filter.repoSlug) {
        q = q.where('repoSlug', '=', filter.repoSlug.trim())
      }
      if (filter.createdByUserId) {
        q = q.where('createdByUserId', '=', filter.createdByUserId.trim())
      }
      if (filter.status) {
        q = q.where('status', '=', filter.status.trim())
      }

      const rows = await q.orderBy('updatedAt', 'desc').execute()
      const search = filter.query?.trim().toLowerCase()
      return rows
        .map(hydrateArtifactRow)
        .filter((item) =>
          search
            ? item.title.toLowerCase().includes(search) || item.slug.toLowerCase().includes(search)
            : true,
        )
    },

    async getArtifact(input: {
      organizationId: string
      workspaceKey: string
      repoSlug: string
      kind: ArtifactKind
      slug: string
      createdByUserId?: string
    }): Promise<ArtifactRecord | null> {
      assertCloudDialect()
      const organizationId = validateOrganizationId(input.organizationId)
      const workspaceKey = WorkspaceModel.validateKey(input.workspaceKey)
      let q = db
        .selectFrom('artifacts')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('workspaceKey', '=', workspaceKey)
        .where('repoSlug', '=', input.repoSlug.trim())
        .where('kind', '=', input.kind)
        .where('slug', '=', input.slug.trim())

      if (input.createdByUserId) {
        q = q.where('createdByUserId', '=', input.createdByUserId.trim())
      }

      const row = await q.orderBy('updatedAt', 'desc').executeTakeFirst()
      return row ? hydrateArtifactRow(row) : null
    },

    async upsertArtifact(input: UpsertArtifactInput): Promise<ArtifactRecord> {
      assertCloudDialect()
      const now = new Date().toISOString()
      const validated = ArtifactModel.validate({
        id: randomUUID(),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        workspaceKey: input.workspaceKey,
        repoSlug: input.repoSlug,
        kind: input.kind,
        slug: input.slug,
        title: input.title,
        status: input.status,
        createdByUserId: input.createdByUserId,
        updatedByUserId: input.updatedByUserId,
        manifestJson: JSON.stringify(input.files),
        createdAt: now,
        updatedAt: now,
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const candidate = validated.data

      const row = await db
        .insertInto('artifacts')
        .values(candidate)
        .onConflict((oc) =>
          oc
            .columns([
              'organizationId',
              'workspaceKey',
              'repoSlug',
              'createdByUserId',
              'kind',
              'slug',
            ])
            .doUpdateSet({
              title: candidate.title,
              status: candidate.status,
              updatedByUserId: candidate.updatedByUserId,
              manifestJson: candidate.manifestJson,
              updatedAt: candidate.updatedAt,
            }),
        )
        .returningAll()
        .executeTakeFirstOrThrow()

      return hydrateArtifactRow(row)
    },
  }
}

// Helpers ---------------------------------------------------------------------
function hydrateArtifactRow(row: ArtifactRow): ArtifactRecord {
  const { manifestJson, ...rest } = row
  return {
    ...rest,
    files: parseArtifactManifest(manifestJson),
  }
}
