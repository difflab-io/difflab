// API -------------------------------------------------------------------------
/** Format a whole integer with locale grouping separators (`389,197`). */
export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** Format a number into compact `k`/`M`/`B` notation (`1.2k`, `389.2k`, `1.4M`). */
export function fmtCompact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

/** Format a USD dollar amount cleanly (`$2,198`, `$42`, `$4.50`, `$0`). */
export function fmtCurrency(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0'
  if (usd >= 1000) return `$${Math.round(usd).toLocaleString('en-US')}`
  if (usd >= 10) return `$${usd.toFixed(0)}`
  return `$${usd.toFixed(2)}`
}

/** Format milliseconds into a compact human-readable duration (`42s`, `12m 5s`, `1h 4m`). */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const sec = Math.round(ms / 1000)
  const hr = Math.floor(sec / 3600)
  const min = Math.floor((sec % 3600) / 60)
  const rem = sec % 60
  if (hr > 0) return `${hr}h ${min}m`
  return min > 0 ? `${min}m ${rem}s` : `${rem}s`
}

/** Format an ISO timestamp as compact relative age (`3h ago`, `4d ago`, `2026-11-12`). */
export function formatRelativeAge(iso: string): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return iso.slice(0, 10)
  const diffMs = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return `${Math.max(1, mins)}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 48) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return iso.slice(0, 10)
}

/** Compute the arithmetic median of a numeric array (or `0` when empty). */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

/** Compute quantile `q` (`0..1`) of a numeric array using linear interpolation. */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 1) return sorted[0] ?? 0
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const weight = pos - lo
  return (sorted[lo] ?? 0) * (1 - weight) + (sorted[hi] ?? 0) * weight
}

/** Round an upper axis bound up to a clean tick ceiling (`1 / 1.5 / 2 / 2.5 / 5 / 10 × 10^n`). */
export function niceMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 1
  const exp = Math.floor(Math.log10(rawMax))
  const mag = 10 ** exp
  const norm = rawMax / mag
  if (norm <= 1) return mag
  if (norm <= 1.5) return 1.5 * mag
  if (norm <= 2) return 2 * mag
  if (norm <= 2.5) return 2.5 * mag
  if (norm <= 5) return 5 * mag
  return 10 * mag
}
