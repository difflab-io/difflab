import { hostname } from 'node:os'
import type { MuxBackend } from 'difflab-db'
import {
  acquireRemoteSandbox,
  attachToRemoteSandbox,
  bootstrapWorkstation,
} from '../services/sandbox.js'

// API -------------------------------------------------------------------------
/** Thin CLI handler for `difflab sandbox bootstrap`. */
export async function runSandboxBootstrap(options: {
  instanceName?: string
  home?: string
  miseToml?: string
  fnoxToml?: string
  caPub?: string
  skipInstall?: boolean
  write: (message: string) => void
}): Promise<void> {
  const result = await bootstrapWorkstation({
    instanceName: options.instanceName?.trim() || hostname(),
    home: options.home,
    miseTomlPath: options.miseToml,
    fnoxTomlPath: options.fnoxToml,
    caPubPath: options.caPub,
    skipInstall: options.skipInstall,
  })
  options.write(
    `Bootstrapped workstation ${result.instanceName} (${result.miseConfigPath}, ${result.starshipConfigPath})`,
  )
}

/** Thin CLI handler for `difflab sandbox attach`. */
export async function runSandboxAttach(options: {
  apiUrl: string
  token: string
  orgSlug: string
  workspaceKey: string
  muxBackend?: MuxBackend
  session?: string
  home?: string
  directSsh?: boolean
  write: (message: string) => void
}): Promise<void> {
  const acquired = await acquireRemoteSandbox({
    apiUrl: options.apiUrl,
    token: options.token,
    orgSlug: options.orgSlug,
    workspaceKey: options.workspaceKey,
    muxBackend: options.muxBackend,
    flowRunId: options.session,
    home: options.home,
  })
  options.write(
    `Connecting to ${acquired.handle.instanceName} (${acquired.handle.mux.backend}:${acquired.handle.mux.session})...`,
  )
  await attachToRemoteSandbox({
    handle: acquired.handle,
    keyPath: acquired.keyPath,
    certPath: acquired.certPath,
    knownHostsPath: acquired.knownHostsPath,
    directSsh: options.directSsh,
  })
}
