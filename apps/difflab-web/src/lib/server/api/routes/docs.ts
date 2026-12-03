import { resolver } from 'hono-openapi'

// Constants -------------------------------------------------------------------
const JSON_CONTENT_TYPE = 'application/json'

// API -------------------------------------------------------------------------
/** Build an OpenAPI JSON response descriptor from a Zod schema. */
export function jsonDoc(description: string, schema: Parameters<typeof resolver>[0]) {
  return {
    description,
    content: {
      [JSON_CONTENT_TYPE]: {
        schema: resolver(schema),
      },
    },
  }
}
