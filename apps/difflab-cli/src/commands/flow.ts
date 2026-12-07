import type { MuxBackend } from 'difflab-db'
import { runFlow } from '../services/sandbox.js'

// API -------------------------------------------------------------------------
/** Thin CLI handler for `difflab flow go <flow> [--remote] [--local-mode host|docker] [--mux herdr|tmux]`. */
export async function runFlowGo(options: {
  flowName: string
  command: string
  cwd: string
  remote: boolean
  localMode: 'host' | 'docker'
  muxBackend: MuxBackend
  dockerImage?: string
  home?: string
  apiUrl?: string
  token?: string
  orgSlug?: string
  workspaceKey?: string
  write: (message: string) => void
}): Promise<void> {
  const result = await runFlow({
    flowName: options.flowName,
    command: options.command,
    cwd: options.cwd,
    remote: options.remote,
    localMode: options.localMode,
    muxBackend: options.muxBackend,
    dockerImage: options.dockerImage,
    home: options.home,
    remoteConfig:
      options.remote && options.apiUrl && options.token && options.orgSlug && options.workspaceKey
        ? {
            apiUrl: options.apiUrl,
            token: options.token,
            orgSlug: options.orgSlug,
            workspaceKey: options.workspaceKey,
          }
        : undefined,
  })
  options.write(`Launched flow ${options.flowName} (${result.session}) -> ${result.flowFile}`)
}
