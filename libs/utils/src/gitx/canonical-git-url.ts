import { GitInspectionError } from './types.js'

// Constants -------------------------------------------------------------------
const GIT_PROTOCOLS = new Set(['https:', 'ssh:'])

// API -------------------------------------------------------------------------
/** Normalizes a supported Git remote to a lowercase, credential-free HTTPS URL. */
export function canonicalGitUrl(value: string): string {
  const raw = value.trim()
  if (
    !raw ||
    /[?#]/.test(raw) ||
    raw.split('/').some((segment) => segment === '.' || segment === '..') ||
    /%2e/i.test(raw)
  )
    throw unsupportedOrigin(value)

  let input = raw
  if (raw.startsWith('git@')) {
    const match = /^git@([^/:?#]+):(.+)$/.exec(raw)
    if (!match) throw unsupportedOrigin(value)
    input = `ssh://git@${match[1]}/${match[2]}`
  }

  let parsed: URL
  try {
    parsed = new URL(input)
  } catch (error) {
    throw new GitInspectionError(`Git origin is not a valid URL: ${value}`, { cause: error })
  }

  if (!GIT_PROTOCOLS.has(parsed.protocol) || parsed.search || parsed.hash || parsed.port)
    throw unsupportedOrigin(value)
  if (parsed.protocol === 'https:' && parsed.username) throw unsupportedOrigin(value)
  if (parsed.protocol === 'ssh:' && parsed.username !== 'git') throw unsupportedOrigin(value)
  if (parsed.password || !parsed.hostname || !parsed.pathname || parsed.pathname === '/')
    throw unsupportedOrigin(value)

  const rawPathParts = parsed.pathname.slice(1).split('/')
  if (rawPathParts.some((part) => part === '.' || part === '..' || !part))
    throw unsupportedOrigin(value)
  const parts = rawPathParts.filter(Boolean)
  if (parts.length === 0) throw unsupportedOrigin(value)
  const last = parts.at(-1)!
  if (/\.git$/i.test(last)) parts[parts.length - 1] = last.slice(0, -4)
  if (!parts.at(-1)) throw unsupportedOrigin(value)
  return `https://${parsed.hostname.toLowerCase()}/${parts.join('/').toLowerCase()}`
}

// Helpers ---------------------------------------------------------------------
function unsupportedOrigin(value: string): GitInspectionError {
  return new GitInspectionError(`Git origin uses an unsupported URL form: ${value}`)
}
