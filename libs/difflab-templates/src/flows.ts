// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- load ambient *.md module declarations for downstream TypeScript consumers
/// <reference path="./templates.d.ts" />
import autoaddressFlow from '../templates/flows/autoaddress.md' with { type: 'text' }
import autoblameFlow from '../templates/flows/autoblame.md' with { type: 'text' }
import autofixFlow from '../templates/flows/autofix.md' with { type: 'text' }
import autoreviewFlow from '../templates/flows/autoreview.md' with { type: 'text' }
import autospecFlow from '../templates/flows/autospec.md' with { type: 'text' }

// Constants -------------------------------------------------------------------
/** Ordered list of bundled default flow names installed into `$DIFFLAB_HOME/flows/`. */
export const DEFAULT_FLOW_NAMES = [
  'autospec',
  'autoreview',
  'autoaddress',
  'autoblame',
  'autofix',
] as const

// Types -----------------------------------------------------------------------
/** Identifier for one of the bundled default flow definitions. */
export type DefaultFlowName = (typeof DEFAULT_FLOW_NAMES)[number]

// API -------------------------------------------------------------------------
/** Bundled default flow definitions installed into `$DIFFLAB_HOME/flows/` by `difflab setup`. */
export const BUNDLED_DEFAULT_FLOWS: Record<DefaultFlowName, string> = {
  autospec: autospecFlow,
  autoreview: autoreviewFlow,
  autoaddress: autoaddressFlow,
  autoblame: autoblameFlow,
  autofix: autofixFlow,
}
