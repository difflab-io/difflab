import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { buildCleanEnv, CLI_ENTRYPOINT, type E2ETestContext } from '../../common/test-harness.js'

// Types -----------------------------------------------------------------------
/** Connected stdio MCP client wrapper for calling tools on an old or current Difflab CLI. */
export type MigrationMcpClient = {
  listTools: () => Promise<string[]>
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{
    isError?: boolean
    structuredContent?: Record<string, unknown>
    text: string
  }>
  close: () => Promise<void>
}

/** Options for connecting to `difflab mcp serve` in migration specs. */
export type ConnectMigrationMcpOptions = {
  entrypoint?: string
  label?: string
}

// API -------------------------------------------------------------------------
/** Spawn `difflab mcp serve` over stdio (for either a published old CLI or the current CLI) and log every tool call. */
export async function connectMigrationMcp(
  ctx: E2ETestContext,
  options: ConnectMigrationMcpOptions = {},
): Promise<MigrationMcpClient> {
  const entrypoint = options.entrypoint ?? CLI_ENTRYPOINT
  const label = options.label ?? 'difflab'
  const env = buildCleanEnv({
    DIFFLAB_HOME: ctx.difflabHome,
    DIFFLAB_MODE: 'local',
  }) as Record<string, string>

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entrypoint, 'mcp', 'serve'],
    stderr: 'pipe',
    env,
  })
  const client = new Client({ name: 'difflab-migrations-e2e', version: '0.1.0' })
  await client.connect(transport)

  return {
    async listTools() {
      const response = await client.listTools()
      const names = response.tools.map((tool) => tool.name)
      await ctx.appendCliLog(
        `=== MCP (${label}) listTools ===\n${JSON.stringify(names, null, 2)}\n\n`,
      )
      return names
    },
    async callTool(name, args) {
      const response = await client.callTool({ name, arguments: args })
      await ctx.appendCliLog(
        `=== MCP (${label}) callTool ${name} ===\nrequest: ${JSON.stringify(args)}\nresponse: ${JSON.stringify(response, null, 2)}\n\n`,
      )
      const content = Array.isArray(response.content) ? response.content : []
      const firstText = content.find(
        (item): item is { type: 'text'; text: string } =>
          typeof item === 'object' && item !== null && 'type' in item && item.type === 'text',
      )
      return {
        isError: Boolean(response.isError),
        structuredContent: response.structuredContent as Record<string, unknown> | undefined,
        text: firstText?.text ?? '',
      }
    },
    async close() {
      await client.close()
    },
  }
}
