import type { PeriodKind, PeriodOption, PeriodSelection } from './types.js'

// Constants -------------------------------------------------------------------
const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

const QUARTER_HINTS = ['Jan – Mar', 'Apr – Jun', 'Jul – Sep', 'Oct – Dec'] as const

// API -------------------------------------------------------------------------
/** Build ordered selectable period entries (most recent first) for `all`, `year`, `quarter`, or `month`. */
export function buildPeriodOptions(
  kind: PeriodKind,
  minDate: string,
  maxDate: string,
): PeriodOption[] {
  const min = parseYmd(minDate)
  const max = parseYmd(maxDate)
  const start = compareYmd(min, max) <= 0 ? min : max
  const end = compareYmd(min, max) <= 0 ? max : min

  if (kind === 'all') {
    const startLabel = `${SHORT_MONTHS[start.month - 1]} ${start.year}`
    const endLabel = `${SHORT_MONTHS[end.month - 1]} ${end.year}`
    return [
      {
        id: 'all',
        kind: 'all',
        label: 'All time',
        hint: startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`,
        from: formatYmd(start.year, start.month, start.day),
        to: formatYmd(end.year, end.month, end.day),
      },
    ]
  }

  if (kind === 'year') {
    const items: PeriodOption[] = []
    for (let y = end.year; y >= start.year; y -= 1) {
      items.push({
        id: `year:${y}`,
        kind: 'year',
        label: String(y),
        hint: 'Jan 1 – Dec 31',
        from: `${y}-01-01`,
        to: `${y}-12-31`,
      })
    }
    return items
  }

  if (kind === 'quarter') {
    const items: PeriodOption[] = []
    const startQ = start.year * 4 + Math.floor((start.month - 1) / 3)
    const endQ = end.year * 4 + Math.floor((end.month - 1) / 3)
    for (let qIdx = endQ; qIdx >= startQ; qIdx -= 1) {
      const year = Math.floor(qIdx / 4)
      const q = (qIdx % 4) + 1
      const startMonth = (q - 1) * 3 + 1
      const endMonth = q * 3
      const endDay = daysInMonth(year, endMonth)
      items.push({
        id: `quarter:${year}-Q${q}`,
        kind: 'quarter',
        label: `Q${q} ${year}`,
        hint: QUARTER_HINTS[q - 1] ?? '',
        from: formatYmd(year, startMonth, 1),
        to: formatYmd(year, endMonth, endDay),
      })
    }
    return items
  }

  const items: PeriodOption[] = []
  const startM = start.year * 12 + (start.month - 1)
  const endM = end.year * 12 + (end.month - 1)
  for (let mIdx = endM; mIdx >= startM; mIdx -= 1) {
    const year = Math.floor(mIdx / 12)
    const month = (mIdx % 12) + 1
    const lastDay = daysInMonth(year, month)
    const mon = SHORT_MONTHS[month - 1] ?? String(month)
    items.push({
      id: `month:${year}-${pad2(month)}`,
      kind: 'month',
      label: `${mon} ${year}`,
      hint: `${mon} 1 – ${mon} ${lastDay}`,
      from: formatYmd(year, month, 1),
      to: formatYmd(year, month, lastDay),
    })
  }
  return items
}

/** Detect the closest `PeriodSelection` matching a `(from, to)` date range. */
export function detectPeriodSelection(
  from: string,
  to: string,
  minDate: string,
  maxDate: string,
  defaultKind: PeriodKind = 'year',
): PeriodSelection {
  const normFrom = from.slice(0, 10)
  const normTo = to.slice(0, 10)

  // Check exact match in order of specificity: month -> quarter -> year -> all.
  for (const kind of ['month', 'quarter', 'year', 'all'] as const) {
    const opts = buildPeriodOptions(kind, minDate, maxDate)
    const exact = opts.find((o) => o.from === normFrom && o.to === normTo)
    if (exact) return exact
  }

  // Common partial-current-year range (e.g. YYYY-01-01 to today in YYYY) maps to Year.
  const f = parseYmd(normFrom)
  const t = parseYmd(normTo)
  if (f.year === t.year && f.month === 1 && f.day === 1) {
    const yearOpt = buildPeriodOptions('year', minDate, maxDate).find(
      (o) => o.id === `year:${f.year}`,
    )
    if (yearOpt) return yearOpt
  }

  // Partial current month (YYYY-MM-01 to today in YYYY-MM) maps to Month.
  if (f.year === t.year && f.month === t.month && f.day === 1) {
    const monthOpt = buildPeriodOptions('month', minDate, maxDate).find(
      (o) => o.id === `month:${f.year}-${pad2(f.month)}`,
    )
    if (monthOpt) return monthOpt
  }

  // Multi-year or custom range falls back to All time or defaultKind's first option.
  if (f.year !== t.year) {
    return buildPeriodOptions('all', minDate, maxDate)[0]!
  }
  return buildPeriodOptions(defaultKind, minDate, maxDate)[0]!
}

// Helpers ---------------------------------------------------------------------
function parseYmd(iso: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!match) {
    const now = new Date()
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() }
  }
  return {
    year: Number(match[1]),
    month: Math.min(12, Math.max(1, Number(match[2]))),
    day: Math.min(31, Math.max(1, Number(match[3]))),
  }
}

function compareYmd(
  a: { year: number; month: number; day: number },
  b: { year: number; month: number; day: number },
): number {
  return a.year - b.year || a.month - b.month || a.day - b.day
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`
}
