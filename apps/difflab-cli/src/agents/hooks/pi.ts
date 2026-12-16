import { join } from 'node:path'
import {
  detectHarnessPresence,
  hookHome,
  inspectShimFile,
  installShimFile,
  SHIM_HEADER,
  type HarnessHookAdapter,
  type HarnessHookInspectResult,
  type HarnessHookInstallResult,
} from './adapter.js'

// Constants -------------------------------------------------------------------
const PI_EXTENSION_FILENAME = 'difflab-metrics.js'

// API -------------------------------------------------------------------------
/** Render the zero-dependency local ESM extension shim installed for Pi coding agent. */
export function buildPiShimContent(): string {
  return [
    SHIM_HEADER,
    '// Auto-generated local Difflab metrics extension for pi (zero external packages).',
    "import { spawnSync } from 'node:child_process'",
    '',
    'export function reportDifflabUsage(payload) {',
    '  try {',
    "    const bin = process.env.DIFFLAB_BIN || 'difflab'",
    "    spawnSync(bin, ['metrics', 'hook', '--harness', 'pi'], {",
    '      input: JSON.stringify(payload),',
    "      stdio: ['pipe', 'ignore', 'ignore'],",
    '      timeout: 5000,',
    '    })',
    '  } catch {',
    '    // Fail-open so metrics collection never interrupts Pi.',
    '  }',
    '}',
    '',
    'export default function difflabMetricsExtension(pi) {',
    "  if (!pi || typeof pi.on !== 'function') return",
    "  pi.on('agent_end', (event, ctx) => {",
    '    try {',
    '      const messages = collectAssistantMessages(event, ctx)',
    '      const modelUsage = []',
    '      for (const msg of messages) {',
    '        const usage = msg.usage',
    "        if (!usage || typeof usage !== 'object') continue",
    '        const model = msg.model || event?.model || ctx?.model?.id',
    '        if (!model) continue',
    '        const tokensInput = toNonNegInt(usage.input ?? usage.input_tokens ?? usage.tokensInput)',
    '        const tokensOutput = toNonNegInt(usage.output ?? usage.output_tokens ?? usage.tokensOutput)',
    '        const tokensCached = toNonNegInt(usage.cacheRead ?? usage.cache_read_input_tokens ?? usage.tokensCached)',
    '        const costUsdMicros = toCostMicros(usage.cost ?? msg.cost ?? usage.costUsd ?? usage.cost_usd)',
    '        if (tokensInput === 0 && tokensOutput === 0 && tokensCached === 0 && costUsdMicros === undefined) {',
    '          continue',
    '        }',
    '        modelUsage.push({',
    "          harness: 'pi',",
    '          model: String(model),',
    '          tokensInput,',
    '          tokensOutput,',
    '          tokensCached,',
    '          ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),',
    '          calls: 1,',
    '        })',
    '      }',
    '      if (modelUsage.length > 0) {',
    '        reportDifflabUsage({ modelUsage })',
    '      } else if (event?.modelUsage || event?.usage) {',
    '        reportDifflabUsage(event)',
    '      }',
    '    } catch {',
    '      // Fail-open on unexpected event payloads.',
    '    }',
    '  })',
    '}',
    '',
    'function collectAssistantMessages(event, ctx) {',
    '  const out = []',
    '  if (Array.isArray(event?.messages)) {',
    '    for (const m of event.messages) {',
    "      if (m && typeof m === 'object' && (!m.role || m.role === 'assistant')) out.push(m)",
    '    }',
    '  }',
    '  if (out.length === 0 && typeof ctx?.sessionManager?.getEntries === "function") {',
    '    const entries = ctx.sessionManager.getEntries()',
    '    if (Array.isArray(entries)) {',
    '      for (const entry of entries) {',
    "        const msg = entry?.type === 'message' ? entry.message : entry",
    "        if (msg && typeof msg === 'object' && msg.role === 'assistant') out.push(msg)",
    '      }',
    '    }',
    '  }',
    '  return out',
    '}',
    '',
    'function toNonNegInt(value) {',
    "  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0",
    '}',
    '',
    'function toCostMicros(value) {',
    "  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {",
    '    return Math.round(value * 1_000_000)',
    '  }',
    "  if (value && typeof value === 'object' && typeof value.total === 'number' && Number.isFinite(value.total) && value.total >= 0) {",
    '    return Math.round(value.total * 1_000_000)',
    '  }',
    '  return undefined',
    '}',
    '',
  ].join('\n')
}

/** Native usage hook adapter for Pi coding agent (`~/.pi/agent/extensions/difflab-metrics.js`). */
export const piHookAdapter: HarnessHookAdapter = {
  id: 'pi',
  kind: 'local_shim',

  configPath(context = {}) {
    return join(hookHome(context), '.pi', 'agent', 'extensions', PI_EXTENSION_FILENAME)
  },

  async detect(context = {}) {
    const home = hookHome(context)
    return detectHarnessPresence([join(home, '.pi')], ['pi'], context.env)
  },

  async inspect(context = {}): Promise<HarnessHookInspectResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    return inspectShimFile('pi', file, detected, buildPiShimContent())
  },

  async install(context = {}): Promise<HarnessHookInstallResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    return installShimFile('pi', file, detected, buildPiShimContent())
  },
}
