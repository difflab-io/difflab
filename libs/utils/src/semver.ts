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

// Helpers ---------------------------------------------------------------------
function parseSemverCore(version: string): number[] {
  return version
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
}
