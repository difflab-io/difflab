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

// API -------------------------------------------------------------------------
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
