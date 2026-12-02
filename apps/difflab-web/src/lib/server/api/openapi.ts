import { z } from 'zod'
import { API_VERSION } from '../runtime.js'
import {
  apiErrorResponseSchema,
  createProjectRequestSchema,
  createProjectResponseSchema,
  getProjectResponseSchema,
  healthResponseSchema,
  linkRepositoryRequestSchema,
  linkRepositoryResponseSchema,
  listProjectsResponseSchema,
  projectSchema,
  repositorySchema,
} from './schemas.js'

// Constants -------------------------------------------------------------------
const JSON_CONTENT_TYPE = 'application/json'

// API -------------------------------------------------------------------------
/** Build the OpenAPI 3.1.0 specification directly from the `/api/*` Zod v4 schemas. */
export function buildOpenApiDocument(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Difflab API',
      version: API_VERSION,
      description: 'Header-versioned JSON HTTP API served by apps/difflab-web.',
    },
    components: {
      schemas: {
        Repository: toOpenApiSchema(repositorySchema),
        Project: toOpenApiSchema(projectSchema),
        CreateProjectRequest: toOpenApiSchema(createProjectRequestSchema, 'input'),
        CreateProjectResponse: toOpenApiSchema(createProjectResponseSchema),
        ListProjectsResponse: toOpenApiSchema(listProjectsResponseSchema),
        GetProjectResponse: toOpenApiSchema(getProjectResponseSchema),
        LinkRepositoryRequest: toOpenApiSchema(linkRepositoryRequestSchema, 'input'),
        LinkRepositoryResponse: toOpenApiSchema(linkRepositoryResponseSchema),
        HealthResponse: toOpenApiSchema(healthResponseSchema),
        ApiErrorResponse: toOpenApiSchema(apiErrorResponseSchema),
      },
    },
    paths: {
      '/api/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Check server health, runtime mode, and API/client version metadata',
          responses: {
            '200': jsonResponse('Health status', 'HealthResponse'),
            '426': jsonResponse('Upgrade required', 'ApiErrorResponse'),
          },
        },
      },
      '/api/projects': {
        get: {
          operationId: 'listProjects',
          summary: 'List projects and linked Git repositories in the active workspace',
          responses: {
            '200': jsonResponse('Workspace projects', 'ListProjectsResponse'),
            '400': jsonResponse('Invalid workspace or request', 'ApiErrorResponse'),
            '401': jsonResponse('Unauthorized', 'ApiErrorResponse'),
            '426': jsonResponse('Upgrade required', 'ApiErrorResponse'),
          },
        },
        post: {
          operationId: 'createProject',
          summary: 'Create a project and optionally link canonical Git repository URLs',
          requestBody: {
            required: true,
            content: {
              [JSON_CONTENT_TYPE]: {
                schema: { $ref: '#/components/schemas/CreateProjectRequest' },
              },
            },
          },
          responses: {
            '201': jsonResponse('Created project', 'CreateProjectResponse'),
            '400': jsonResponse('Validation error', 'ApiErrorResponse'),
            '401': jsonResponse('Unauthorized', 'ApiErrorResponse'),
            '409': jsonResponse('Project or repository conflict', 'ApiErrorResponse'),
            '426': jsonResponse('Upgrade required', 'ApiErrorResponse'),
          },
        },
      },
      '/api/projects/{key}': {
        get: {
          operationId: 'getProject',
          summary: 'Fetch a single project by key in the active workspace',
          parameters: [
            {
              name: 'key',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': jsonResponse('Project details', 'GetProjectResponse'),
            '400': jsonResponse('Invalid project key or workspace', 'ApiErrorResponse'),
            '401': jsonResponse('Unauthorized', 'ApiErrorResponse'),
            '404': jsonResponse('Project not found', 'ApiErrorResponse'),
            '426': jsonResponse('Upgrade required', 'ApiErrorResponse'),
          },
        },
      },
      '/api/projects/{key}/repositories': {
        post: {
          operationId: 'linkRepository',
          summary: 'Link a canonical Git remote URL to an existing project',
          parameters: [
            {
              name: 'key',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              [JSON_CONTENT_TYPE]: {
                schema: { $ref: '#/components/schemas/LinkRepositoryRequest' },
              },
            },
          },
          responses: {
            '200': jsonResponse('Linked repository', 'LinkRepositoryResponse'),
            '400': jsonResponse('Validation error', 'ApiErrorResponse'),
            '401': jsonResponse('Unauthorized', 'ApiErrorResponse'),
            '404': jsonResponse('Project not found', 'ApiErrorResponse'),
            '409': jsonResponse('Repository already linked to another project', 'ApiErrorResponse'),
            '426': jsonResponse('Upgrade required', 'ApiErrorResponse'),
          },
        },
      },
    },
  }
}

// Helpers ---------------------------------------------------------------------
function toOpenApiSchema(
  schema: z.ZodType,
  io: 'input' | 'output' = 'output',
): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema, { io }) as Record<string, unknown>
  delete jsonSchema.$schema
  return jsonSchema
}

function jsonResponse(description: string, schemaName: string): Record<string, unknown> {
  return {
    description,
    content: {
      [JSON_CONTENT_TYPE]: {
        schema: { $ref: `#/components/schemas/${schemaName}` },
      },
    },
  }
}
