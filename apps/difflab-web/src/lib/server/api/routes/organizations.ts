import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  createOrganizationRequestSchema,
  createOrganizationResponseSchema,
  createTeamRequestSchema,
  createTeamResponseSchema,
  getOrganizationResponseSchema,
  listOrganizationsResponseSchema,
  listTeamsResponseSchema,
  upsertTeamMemberRequestSchema,
  upsertTeamMemberResponseSchema,
} from '../dtos/organizations.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import { OrganizationService } from '../services/organizations.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/organizations` and nested `/teams` route group. */
export function createOrganizationRoutes(
  orgService = new OrganizationService(),
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', createRequireAuthMiddleware(authService))

  router.get(
    '/',
    describeRoute({
      operationId: 'listOrganizations',
      summary: 'List organizations accessible to the authenticated user',
      responses: {
        200: jsonDoc('User organizations', listOrganizationsResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const organizations = await orgService.list(session)
      return c.json({ organizations })
    },
  )

  router.post(
    '/',
    describeRoute({
      operationId: 'createOrganization',
      summary: 'Create an organization with a unique handle and automatic default team',
      responses: {
        201: jsonDoc('Created organization and default team', createOrganizationResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        409: jsonDoc('Organization handle already taken', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', createOrganizationRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      annotateWideEvent({ organization_slug: body.slug })
      const result = await orgService.create(session, body)
      return c.json(result, 201)
    },
  )

  router.get(
    '/:slug',
    describeRoute({
      operationId: 'getOrganization',
      summary: 'Fetch an organization by its unique handle',
      responses: {
        200: jsonDoc('Organization details', getOrganizationResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const slug = c.req.param('slug')
      const organization = await orgService.getBySlug(session, slug)
      return c.json({ organization })
    },
  )

  router.get(
    '/:slug/teams',
    describeRoute({
      operationId: 'listTeams',
      summary: 'List teams in an organization',
      responses: {
        200: jsonDoc('Organization teams', listTeamsResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const slug = c.req.param('slug')
      const teams = await orgService.listTeams(session, slug)
      return c.json({ teams })
    },
  )

  router.post(
    '/:slug/teams',
    describeRoute({
      operationId: 'createTeam',
      summary: 'Create a custom team in an organization',
      responses: {
        201: jsonDoc('Created team', createTeamResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
        409: jsonDoc('Team slug already exists', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', createTeamRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const slug = c.req.param('slug') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ organization_slug: slug, team_slug: body.slug })
      const team = await orgService.createTeam(session, slug, body)
      return c.json({ team }, 201)
    },
  )

  router.post(
    '/:slug/teams/:teamSlug/members',
    describeRoute({
      operationId: 'upsertTeamMember',
      summary: 'Add or update a member on an organization team',
      responses: {
        200: jsonDoc('Updated team member', upsertTeamMemberResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Organization or team not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', upsertTeamMemberRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const slug = c.req.param('slug') ?? ''
      const teamSlug = c.req.param('teamSlug') ?? ''
      const body = c.req.valid('json')
      const member = await orgService.upsertTeamMember(session, slug, teamSlug, body)
      return c.json({ member })
    },
  )

  return router
}
