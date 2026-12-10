import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { SandboxService } from '../../sandboxes/service.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  acquireSandboxRequestSchema,
  acquireSandboxResponseSchema,
  deleteVaultSecretResponseSchema,
  endSandboxSessionResponseSchema,
  listSandboxSessionsResponseSchema,
  listVaultSecretsResponseSchema,
  releaseSandboxResponseSchema,
  sandboxSessionDTO,
  sandboxStatusResponseSchema,
  upsertVaultSecretRequestSchema,
  upsertVaultSecretResponseSchema,
  upsertWorkstationConfigRequestSchema,
  vaultSecretMetaDTO,
  workstationConfigDTO,
  workstationConfigResponseSchema,
} from '../dtos/sandboxes.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/sandboxes` route group (acquire, status, release, and org workstation config). */
export function createSandboxRoutes(
  sandboxService = new SandboxService(),
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', createRequireAuthMiddleware(authService))

  router.post(
    '/acquire',
    describeRoute({
      operationId: 'acquireSandbox',
      summary: 'Acquire or reuse a persistent user sandbox and sign a short-lived SSH User CA cert',
      responses: {
        200: jsonDoc('Sandbox connection handle', acquireSandboxResponseSchema),
        400: jsonDoc('Invalid request or public key', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization or workspace not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox provider unavailable', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', acquireSandboxRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      annotateWideEvent({
        organization_slug: body.orgSlug,
        workspace_key: body.workspaceKey,
        mux_backend: body.muxBackend,
      })
      const handle = await sandboxService.acquire(session, body)
      return c.json(handle)
    },
  )

  router.get(
    '/:id/status',
    describeRoute({
      operationId: 'getSandboxStatus',
      summary: 'Inspect the live status of a provisioned sandbox',
      responses: {
        200: jsonDoc('Sandbox status', sandboxStatusResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox provider unavailable', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const status = await sandboxService.getStatus(session, c.req.param('id') ?? '')
      return c.json(status)
    },
  )

  router.post(
    '/:id/release',
    describeRoute({
      operationId: 'releaseSandbox',
      summary: 'Release or stop a provisioned sandbox',
      responses: {
        200: jsonDoc('Release confirmation', releaseSandboxResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox provider unavailable', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const result = await sandboxService.release(session, c.req.param('id') ?? '')
      return c.json(result)
    },
  )

  router.get(
    '/:id/sessions',
    describeRoute({
      operationId: 'listSandboxSessions',
      summary: 'List active and ended mux sessions for a sandbox (owner or org admin)',
      responses: {
        200: jsonDoc('Sandbox sessions', listSandboxSessionsResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const sessions = await sandboxService.listSessions(session, c.req.param('id') ?? '')
      return c.json({ sessions: sessions.map(sandboxSessionDTO.toDTO) })
    },
  )

  router.post(
    '/:id/sessions/:sessionId/end',
    describeRoute({
      operationId: 'endSandboxSession',
      summary: 'Mark an active sandbox mux session ended (owner or org admin)',
      responses: {
        200: jsonDoc('Ended sandbox session', endSandboxSessionResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox or session not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const ended = await sandboxService.endSession(
        session,
        c.req.param('id') ?? '',
        c.req.param('sessionId') ?? '',
      )
      return c.json({ session: sandboxSessionDTO.toDTO(ended) })
    },
  )

  router.get(
    '/workstations/:orgSlug',
    describeRoute({
      operationId: 'getOrgWorkstationConfig',
      summary: 'Fetch an organization workstation mise.toml and optional fnox.toml config',
      responses: {
        200: jsonDoc('Workstation config', workstationConfigResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const config = await sandboxService.getWorkstationConfig(
        session,
        c.req.param('orgSlug') ?? '',
      )
      return c.json({ config: config ? workstationConfigDTO.toDTO(config) : null })
    },
  )

  router.put(
    '/workstations/:orgSlug',
    describeRoute({
      operationId: 'upsertOrgWorkstationConfig',
      summary:
        'Save an organization workstation mise.toml and optional fnox.toml (no plaintext secrets)',
      responses: {
        200: jsonDoc('Saved workstation config', workstationConfigResponseSchema),
        400: jsonDoc('Invalid config payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    validator('json', upsertWorkstationConfigRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const config = await sandboxService.upsertWorkstationConfig(
        session,
        c.req.param('orgSlug') ?? '',
        body,
      )
      return c.json({ config: workstationConfigDTO.toDTO(config) })
    },
  )

  router.get(
    '/vault/:orgSlug',
    describeRoute({
      operationId: 'listOrgVaultSecrets',
      summary: 'List encrypted org vault secret keys (plaintext values are never returned)',
      responses: {
        200: jsonDoc('Vault secret metadata list', listVaultSecretsResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const secrets = await sandboxService.listVaultSecrets(session, c.req.param('orgSlug') ?? '')
      return c.json({ secrets: secrets.map(vaultSecretMetaDTO.toDTO) })
    },
  )

  router.put(
    '/vault/:orgSlug',
    describeRoute({
      operationId: 'upsertOrgVaultSecret',
      summary: 'Encrypt and store an org vault secret (write-only)',
      responses: {
        200: jsonDoc('Stored vault secret metadata', upsertVaultSecretResponseSchema),
        400: jsonDoc('Invalid key or value', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    validator('json', upsertVaultSecretRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const secret = await sandboxService.upsertVaultSecret(
        session,
        c.req.param('orgSlug') ?? '',
        body,
      )
      return c.json({ secret: vaultSecretMetaDTO.toDTO(secret) })
    },
  )

  router.delete(
    '/vault/:orgSlug/:key',
    describeRoute({
      operationId: 'deleteOrgVaultSecret',
      summary: 'Delete an org vault secret by key name',
      responses: {
        200: jsonDoc('Delete confirmation', deleteVaultSecretResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const result = await sandboxService.deleteVaultSecret(
        session,
        c.req.param('orgSlug') ?? '',
        c.req.param('key') ?? '',
      )
      return c.json(result)
    },
  )

  return router
}
