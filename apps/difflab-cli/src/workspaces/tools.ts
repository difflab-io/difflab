import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { readWorkspaceContext } from '../context.js'
import { defineTool } from '../tools.js'

// Constants -------------------------------------------------------------------
const setupHint = 'Use the difflab-init skill to set up this repository with the Difflab CLI.'

const repositoryOutput = z.strictObject({
  id: z.string(),
  origin: z.string(),
  slug: z.string(),
  localPath: z.string(),
})

const relatedRepositoryOutput = z.strictObject({
  id: z.string(),
  origin: z.string(),
  slug: z.string(),
})

const workspaceContextOutput = z.strictObject({
  workspace: z.strictObject({ id: z.string(), name: z.string() }),
  repository: repositoryOutput,
  relatedRepositories: z.array(relatedRepositoryOutput),
  root: z.string(),
})

const projectContextOutput = z.strictObject({
  project: z.strictObject({ id: z.string(), name: z.string() }),
  repository: repositoryOutput,
  relatedRepositories: z.array(relatedRepositoryOutput),
  root: z.string(),
})

// API -------------------------------------------------------------------------
/** Create MCP tools for reading workspace context (plus deprecated `project_context` alias). */
export function createWorkspaceTools(home?: string) {
  return [
    defineTool(
      'workspace_context',
      {
        description:
          'Read the configured Difflab workspace and GitHub repository for an existing absolute cwd. Never sets up or modifies Git-tracked files.',
        inputSchema: z.strictObject({
          cwd: z.string().refine(isAbsolute, 'cwd must be an absolute existing directory'),
        }),
        outputSchema: workspaceContextOutput,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ cwd }) => readWorkspaceContext(cwd, home),
      { errorHint: setupHint },
    ),
    defineTool(
      'project_context',
      {
        description:
          'Deprecated alias for workspace_context (removed in DIFF-333). Read the configured Difflab workspace and GitHub repository for an existing absolute cwd.',
        inputSchema: z.strictObject({
          cwd: z.string().refine(isAbsolute, 'cwd must be an absolute existing directory'),
        }),
        outputSchema: projectContextOutput,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ cwd }) => {
        const ctx = await readWorkspaceContext(cwd, home)
        return {
          project: ctx.workspace,
          repository: ctx.repository,
          relatedRepositories: ctx.relatedRepositories,
          root: ctx.root,
        }
      },
      { errorHint: setupHint },
    ),
  ]
}

/** Default workspace-context MCP tools. */
export const workspaceTools = createWorkspaceTools()
