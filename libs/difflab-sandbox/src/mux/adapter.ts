import type { MuxBackend } from 'difflab-db'
import {
  defaultMuxCommandRunner,
  defineMuxAdapter,
  normalizeMuxSession,
  shellQuote,
  type MuxAdapter,
  type MuxAdapterDefinition,
  type MuxAdapterFactory,
  type MuxAdapterFactoryContext,
  type MuxAdapterOptions,
  type MuxCommandRunner,
  type MuxLaunchWindowInput,
  type MuxLaunchWindowResult,
  type MuxWindowInfo,
} from '../core/mux.js'
import { DIFFLAB_FLOWS_SESSION, normalizeMuxWindow } from '../workstation.js'
import { herdrMuxAdapter } from './herdr.js'
import { tmuxMuxAdapter } from './tmux.js'

// API -------------------------------------------------------------------------
export {
  defaultMuxCommandRunner,
  defineMuxAdapter,
  DIFFLAB_FLOWS_SESSION,
  herdrMuxAdapter,
  normalizeMuxSession,
  normalizeMuxWindow,
  shellQuote,
  tmuxMuxAdapter,
  type MuxAdapter,
  type MuxAdapterDefinition,
  type MuxAdapterFactory,
  type MuxAdapterFactoryContext,
  type MuxAdapterOptions,
  type MuxCommandRunner,
  type MuxLaunchWindowInput,
  type MuxLaunchWindowResult,
  type MuxWindowInfo,
}

/** Create a `MuxAdapter` for the user-selected backend (`herdr` or `tmux`). */
export function createMuxAdapter(
  backend: MuxBackend = 'herdr',
  options: MuxAdapterOptions = {},
): MuxAdapter {
  return backend === 'tmux' ? tmuxMuxAdapter(options) : herdrMuxAdapter(options)
}
