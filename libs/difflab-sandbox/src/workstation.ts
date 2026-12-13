import type { MuxBackend } from 'difflab-db'
import { mergeMiseToml } from 'utils/misex'

// Constants -------------------------------------------------------------------
/** Default dedicated multiplexer session name shared by local and remote Difflab flow runs. */
export const DIFFLAB_FLOWS_SESSION = 'difflab-flows'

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

// API -------------------------------------------------------------------------
/** Opaquely merge mandatory platform base settings with an organization's `mise.toml`. */
export function mergeWorkstationMiseToml(orgMiseToml: string, instanceName: string): string {
  return mergeMiseToml({
    baseHeaderComment:
      'Managed by Difflab platform base layer (cannot be removed by org mise.toml)',
    env: {
      DIFFLAB_WORKSTATION: '1',
      DIFFLAB_INSTANCE_NAME: instanceName,
    },
    overlayComment: 'Organization workstation_configs.mise_toml',
    overlayToml: orgMiseToml,
  })
}

/** Build the interactive mux attach command executed locally or on a sandbox host for `backend` and `session`. */
export function buildMuxAttachCommand(
  backend: MuxBackend,
  session: string = DIFFLAB_FLOWS_SESSION,
  windowTarget?: string,
): string {
  const safeSession = sanitizeMuxSessionName(session)
  if (backend === 'herdr') {
    if (windowTarget?.trim()) {
      return `herdr --session ${safeSession} workspace focus ${windowTarget.trim()} && herdr session attach ${safeSession}`
    }
    return `herdr session attach ${safeSession}`
  }
  if (windowTarget?.trim()) {
    return `tmux select-window -t ${safeSession}:${windowTarget.trim()} 2>/dev/null || true; tmux new-session -A -s ${safeSession}`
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
  return cleaned || DIFFLAB_FLOWS_SESSION
}

/** Normalize a mux window or workspace label (`<flow>-<slug>`, `ok:<label>`, `fail:<label>`, or `<repo>/<label>`). */
export function normalizeMuxWindow(raw: string): string {
  const cleaned = raw
    .trim()
    .replaceAll(/[^a-zA-Z0-9._:/-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned || 'flow-run'
}

/** Derive a deterministic, starship-friendly instance name for a persistent user workstation. */
export function buildSandboxInstanceName(orgSlug: string, userId: string): string {
  const orgPart = sanitizeMuxSessionName(orgSlug).slice(0, 18)
  const userPart = sanitizeMuxSessionName(userId).slice(0, 12)
  return `difflab-${orgPart}-${userPart}`
}
