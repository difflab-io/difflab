// Constants -------------------------------------------------------------------
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

// API -------------------------------------------------------------------------
/** Compare two dotted semantic version strings (`major.minor.patch`), ignoring leading `v` and prerelease suffixes. */
export function compareSemver(a: string, b: string): number {
  const partsA = parseSemverCore(a)
  const partsB = parseSemverCore(b)
  for (let i = 0; i < 3; i += 1) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Check whether `requested` falls within the semver breaking-compatibility range of `supported`:
 * - Pre-1.0 (`0.x.y`): same minor (`>= 0.<minor>.<patch>` and `< 0.<minor+1>.0`).
 * - Post-1.0 (`>= 1.0.0`): same major (`>= <major>.<minor>.<patch>` and `< <major+1>.0.0`).
 * - Non-semver legacy strings (such as retiring date versions): exact string match.
 */
export function isSemverCompatible(requested: string, supported: string): boolean {
  const req = parseStrictSemver(requested.trim())
  const sup = parseStrictSemver(supported.trim())
  if (!req || !sup) return requested.trim() === supported.trim()
  if (sup[0] === 0) {
    return req[0] === 0 && req[1] === sup[1] && req[2] >= sup[2]
  }
  return req[0] === sup[0] && compareSemver(requested, supported) >= 0
}

// Helpers ---------------------------------------------------------------------
function parseStrictSemver(version: string): [number, number, number] | null {
  const match = SEMVER_RE.exec(version)
  if (!match) return null
  return [
    Number.parseInt(match[1]!, 10),
    Number.parseInt(match[2]!, 10),
    Number.parseInt(match[3]!, 10),
  ]
}

function parseSemverCore(version: string): number[] {
  return version
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
}
