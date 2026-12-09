import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { logTools } from '../logs/tools.js'
import { metricsTools } from '../metrics/tools.js'
import { templateTools } from '../templates/tools.js'
import { workspaceTools } from '../workspaces/tools.js'

// API -------------------------------------------------------------------------
export async function serveMcp(version = '0.1.0'): Promise<void> {
  const server = new McpServer({ name: 'difflab', version })
  for (const tool of [...workspaceTools, ...templateTools, ...logTools, ...metricsTools]) {
    server.registerTool(tool.name, tool.config, tool.callback)
  }
  await server.connect(new StdioServerTransport())
}
