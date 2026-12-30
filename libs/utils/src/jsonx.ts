// API -------------------------------------------------------------------------
/** Parse newline-delimited JSON object records from `raw`, skipping blank or non-JSON lines. */
export function parseJsonLines(raw: string): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        results.push(parsed as Record<string, unknown>)
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return results
}
