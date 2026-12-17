import { join } from 'node:path'
import { detectHarnessPresence } from '../harness.js'
import {
  buildShimHeader,
  hookHome,
  inspectShimFile,
  installShimFile,
  type HarnessHookAdapter,
  type HarnessHookContext,
  type HarnessHookTarget,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** Render the zero-dependency local ESM plugin shim installed for OpenCode. */
export function buildOpenCodeShimContent(target: HarnessHookTarget): string {
  const spawnArgs = JSON.stringify([...target.args, '--harness', 'opencode'])
  const binExpr = target.binaryEnvVar
    ? `process.env[${JSON.stringify(target.binaryEnvVar)}] || ${JSON.stringify(target.binary)}`
    : JSON.stringify(target.binary)

  return [
    buildShimHeader(target),
    `// Auto-generated local metrics plugin for opencode (managed by ${target.id}; zero external packages).`,
    "import { spawnSync } from 'node:child_process'",
    '',
    'export function reportUsage(payload) {',
    '  try {',
    `    const bin = ${binExpr}`,
    `    spawnSync(bin, ${spawnArgs}, {`,
    '      input: JSON.stringify(payload),',
    "      stdio: ['pipe', 'ignore', 'ignore'],",
    '      timeout: 5000,',
    '    })',
    '  } catch {',
    '    // Fail-open so metrics collection never interrupts OpenCode.',
    '  }',
    '}',
    '',
    'export const reportDifflabUsage = reportUsage',
    '',
    'export const DifflabMetricsPlugin = async () => {',
    '  const messagesBySession = new Map()',
    '',
    '  return {',
    '    event: async (input) => {',
    '      try {',
    '        const event = input?.event ?? input',
    '        if (!event || typeof event !== "object") return',
    '',
    '        if (event.type === "message.updated") {',
    '          const info = event.properties?.info ?? event.properties ?? event.message',
    '          if (!info || typeof info !== "object") return',
    '          if (info.role && info.role !== "assistant") return',
    '          const model = info.modelID || info.modelId || info.model',
    '          const tokens = info.tokens ?? info.usage',
    '          if (!model || !tokens || typeof tokens !== "object") return',
    '          const sessionId = String(info.sessionID ?? info.sessionId ?? event.properties?.sessionID ?? "default")',
    '          let bucket = messagesBySession.get(sessionId)',
    '          if (!bucket) {',
    '            bucket = new Map()',
    '            messagesBySession.set(sessionId, bucket)',
    '          }',
    '          const id = String(info.id ?? `msg-${bucket.size + 1}`)',
    '          const costUsdMicros = toCostMicros(info.cost ?? tokens.cost ?? tokens.costUsd ?? tokens.cost_usd)',
    '          bucket.set(id, {',
    "            harness: 'opencode',",
    '            model: String(model),',
    '            tokensInput: toNonNegInt(tokens.input ?? tokens.input_tokens ?? tokens.tokensInput),',
    '            tokensOutput: toNonNegInt(tokens.output ?? tokens.output_tokens ?? tokens.tokensOutput),',
    '            tokensCached: toNonNegInt(tokens.cache?.read ?? tokens.cache_read_input_tokens ?? tokens.tokensCached),',
    '            ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),',
    '            calls: 1,',
    '          })',
    '          return',
    '        }',
    '',
    '        if (event.type === "session.idle") {',
    '          const sessionId = event.properties?.sessionID ?? event.properties?.sessionId',
    '          const bucket = sessionId ? messagesBySession.get(String(sessionId)) : messagesBySession.get("default")',
    '          const items = bucket',
    '            ? [...bucket.values()]',
    '            : [...messagesBySession.values()].flatMap((m) => [...m.values()])',
    '          if (items.length > 0) {',
    '            reportUsage({',
    '              ...(sessionId ? { sessionId: String(sessionId) } : {}),',
    '              hookEvent: "session.idle",',
    '              modelUsage: items,',
    '            })',
    '          } else if (event.properties?.modelUsage || event.properties?.usage) {',
    '            reportUsage({',
    '              ...(sessionId ? { sessionId: String(sessionId) } : {}),',
    '              hookEvent: "session.idle",',
    '              ...event.properties,',
    '            })',
    '          }',
    '        }',
    '      } catch {',
    '        // Fail-open on unexpected event payloads.',
    '      }',
    '    },',
    '  }',
    '}',
    '',
    'export default DifflabMetricsPlugin',
    '',
    'function toNonNegInt(value) {',
    "  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0",
    '}',
    '',
    'function toCostMicros(value) {',
    "  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {",
    '    return Math.round(value * 1_000_000)',
    '  }',
    "  if (value && typeof value === 'object' && typeof value.total === 'number' && Number.isFinite(value.total) && value.total > 0) {",
    '    return Math.round(value.total * 1_000_000)',
    '  }',
    '  return undefined',
    '}',
    '',
  ].join('\n')
}

/** Native hook adapter for OpenCode (`~/.config/opencode/plugins/<shimFilename>`). */
export const opencodeHookAdapter: HarnessHookAdapter = {
  id: 'opencode',
  kind: 'local_shim',

  configPath(context) {
    return join(opencodeConfigDir(context), 'plugins', context.target.shimFilename)
  },

  async detect(context) {
    return detectHarnessPresence([opencodeConfigDir(context)], ['opencode'], context.env)
  },

  async inspect(context) {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    return inspectShimFile(
      'opencode',
      file,
      detected,
      context.target,
      buildOpenCodeShimContent(context.target),
    )
  },

  async install(context) {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    return installShimFile(
      'opencode',
      file,
      detected,
      context.target,
      buildOpenCodeShimContent(context.target),
    )
  },
}

// Helpers ---------------------------------------------------------------------
function opencodeConfigDir(context: HarnessHookContext): string {
  if (context.home) {
    return join(hookHome(context), '.config', 'opencode')
  }
  const xdg = context.env?.XDG_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME
  if (xdg && xdg.trim()) {
    return join(xdg, 'opencode')
  }
  return join(hookHome(context), '.config', 'opencode')
}
