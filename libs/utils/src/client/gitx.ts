// Constants -------------------------------------------------------------------
const GIT_PROTOCOLS = new Set(['https:', 'ssh:'])

// Types -----------------------------------------------------------------------
/** Recognized Git forge kinds for repository icon rendering. */
export type GitForgeKind = 'github' | 'gitlab' | 'bitbucket' | 'codeberg' | 'git'

/** Parsed display metadata derived from a repository remote URL and slug. */
export type ParsedRepoRemote = {
  readonly forge: GitForgeKind
  readonly host: string
  readonly displayName: string
  readonly webUrl: string | null
}

/** An error raised when Git metadata cannot be inspected or is invalid. */
export class GitInspectionError extends Error {
  /** Creates a Git inspection error with an optional underlying cause. */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'GitInspectionError'
  }
}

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

/** Returns a filesystem-safe stable slug for a canonical repository URL. */
export function repositorySlug(url: string): string {
  try {
    const parsed = new URL(canonicalGitUrl(url))
    return `${parsed.hostname}--${parsed.pathname.slice(1).replaceAll('/', '--')}`
  } catch (error) {
    if (error instanceof GitInspectionError) throw error
    throw new GitInspectionError(`Git origin does not identify a repository: ${url}`, {
      cause: error,
    })
  }
}

/** Infer forge, human-readable `owner/repo` label, and browsable HTTPS URL from any Git remote. */
export function parseRepoRemote(
  remoteUrl?: string | null,
  fallbackSlug?: string | null,
): ParsedRepoRemote {
  const raw = (remoteUrl ?? '').trim()
  if (raw) {
    const parsed = parseRawRemote(raw)
    if (parsed) return parsed
  }

  const slug = (fallbackSlug ?? '').trim()
  if (slug) {
    const parts = slug.split('--').filter(Boolean)
    if (parts.length >= 3) {
      const host = parts[0]!
      const path = parts.slice(1).join('/')
      return {
        forge: detectForge(host),
        host,
        displayName: path,
        webUrl: `https://${host}/${path}`,
      }
    }
    return {
      forge: 'git',
      host: '',
      displayName: slug,
      webUrl: null,
    }
  }

  return {
    forge: 'git',
    host: '',
    displayName: 'Repository',
    webUrl: null,
  }
}

// Helpers ---------------------------------------------------------------------
function unsupportedOrigin(value: string): GitInspectionError {
  return new GitInspectionError(`Git origin uses an unsupported URL form: ${value}`)
}

function parseRawRemote(raw: string): ParsedRepoRemote | null {
  // SCP-style SSH: git@host:owner/repo(.git)
  const scpMatch = raw.match(/^(?:[^@]+@)?([^:/\s]+):(.+)$/)
  if (scpMatch && !raw.includes('://')) {
    const host = scpMatch[1]!.toLowerCase()
    const path = stripGitSuffix(scpMatch[2]!)
    return {
      forge: detectForge(host),
      host,
      displayName: path || host,
      webUrl: path ? `https://${host}/${path}` : `https://${host}`,
    }
  }

  try {
    const url = new URL(raw)
    const host = url.hostname.toLowerCase()
    const path = stripGitSuffix(url.pathname)
    const webUrl =
      url.protocol === 'http:' || url.protocol === 'https:'
        ? `${url.protocol}//${url.host}${path ? `/${path}` : ''}`
        : `https://${host}${path ? `/${path}` : ''}`
    return {
      forge: detectForge(host),
      host,
      displayName: path || host,
      webUrl,
    }
  } catch {
    return null
  }
}

function stripGitSuffix(pathname: string): string {
  return pathname
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
}

function detectForge(host: string): GitForgeKind {
  const normalized = host.toLowerCase()
  if (normalized === 'github.com' || normalized.endsWith('.github.com')) return 'github'
  if (normalized === 'gitlab.com' || normalized.includes('gitlab')) return 'gitlab'
  if (normalized === 'bitbucket.org' || normalized.includes('bitbucket')) return 'bitbucket'
  if (
    normalized === 'codeberg.org' ||
    normalized.includes('forgejo') ||
    normalized.includes('gitea')
  ) {
    return 'codeberg'
  }
  return 'git'
}
