import type { MuxBackend } from 'difflab-db'

// Constants -------------------------------------------------------------------
/** Mandatory base tools opaquely layered onto every Difflab workstation by `difflab sandbox bootstrap`. */
export const MANDATORY_WORKSTATION_TOOLS = [
  'difflab',
  'diffbook',
  'diffwiki',
  'fnox',
  'tmux',
  'zinit',
  'herdrcore',
  'starship',
] as const

const BASE_MISE_HEADER = `# Managed by Difflab platform base layer (cannot be removed by org mise.toml)
[env]
DIFFLAB_WORKSTATION = "1"
`

// API -------------------------------------------------------------------------
/** Opaquely merge mandatory platform base settings with an organization's `mise.toml`. */
export function mergeWorkstationMiseToml(orgMiseToml: string, instanceName: string): string {
  const trimmed = orgMiseToml.trim()
  const baseBlock = `${BASE_MISE_HEADER}DIFFLAB_INSTANCE_NAME = ${JSON.stringify(instanceName)}\n`
  if (!trimmed) return baseBlock
  return `${baseBlock}\n# Organization workstation_configs.mise_toml\n${trimmed}\n`
}

/** Build the interactive mux attach command executed on a sandbox host for `backend` and `session`. */
export function buildMuxAttachCommand(backend: MuxBackend, session: string): string {
  const safeSession = sanitizeMuxSessionName(session)
  if (backend === 'herdr') {
    return `herdr attach --session ${safeSession}`
  }
  return `tmux new-session -A -s ${safeSession}`
}

/** Normalize a mux session name to safe shell-friendly characters. */
export function sanitizeMuxSessionName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'difflab'
}

/** Derive a deterministic, starship-friendly instance name for a persistent user workstation. */
export function buildSandboxInstanceName(orgSlug: string, userId: string): string {
  const orgPart = sanitizeMuxSessionName(orgSlug).slice(0, 18)
  const userPart = sanitizeMuxSessionName(userId).slice(0, 12)
  return `difflab-${orgPart}-${userPart}`
}
