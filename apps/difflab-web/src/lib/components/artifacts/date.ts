// Constants -------------------------------------------------------------------
const SLUG_DATE_PREFIX_REGEX = /^(\d{2})(\d{2})(\d{2})(?:[-_]|$)/
const ISO_DATE_PREFIX_REGEX = /^(\d{4}-\d{2}-\d{2})/

const UTC_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

// API -------------------------------------------------------------------------
/** Parse a `YYMMDD` artifact slug prefix (e.g. `261206-my-plan`) into an ISO date `YYYY-MM-DD`, or `null`. */
export function parseSlugDateIso(slug: string): string | null {
  const match = slug.match(SLUG_DATE_PREFIX_REGEX)
  if (!match) return null
  const yy = Number.parseInt(match[1]!, 10)
  const mm = Number.parseInt(match[2]!, 10)
  const dd = Number.parseInt(match[3]!, 10)
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null
  const yyyy = 2000 + yy
  const check = new Date(Date.UTC(yyyy, mm - 1, dd))
  if (
    check.getUTCFullYear() !== yyyy ||
    check.getUTCMonth() !== mm - 1 ||
    check.getUTCDate() !== dd
  ) {
    return null
  }
  return `${yyyy}-${match[2]}-${match[3]}`
}

/** Build a lexicographically sortable key prioritizing the `YYMMDD` slug date prefix, then `updatedAt`, then `slug`. */
export function artifactSortKey(slug: string, updatedAt: string): string {
  const dateIso = parseSlugDateIso(slug) ?? extractIsoDate(updatedAt) ?? '0000-00-00'
  return `${dateIso}|${updatedAt}|${slug}`
}

/** Format an artifact's display date (`MMM d, yyyy` UTC) from its `YYMMDD` slug prefix, falling back to `updatedAt`. */
export function formatArtifactDate(slug: string, updatedAt: string): string | null {
  const dateIso = parseSlugDateIso(slug) ?? extractIsoDate(updatedAt)
  if (!dateIso) return null
  const parsed = Date.parse(`${dateIso}T00:00:00Z`)
  if (!Number.isFinite(parsed)) return null
  return UTC_DATE_FORMATTER.format(new Date(parsed))
}

// Helpers ---------------------------------------------------------------------
function extractIsoDate(value: string): string | null {
  const match = value.match(ISO_DATE_PREFIX_REGEX)
  return match?.[1] ?? null
}
