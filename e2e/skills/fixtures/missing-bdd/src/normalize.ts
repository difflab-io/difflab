export function normalizeObject(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)))
}

if (import.meta.main) {
  const parsed = JSON.parse(process.argv[2] ?? '{}') as Record<string, unknown>
  console.log(JSON.stringify(normalizeObject(parsed)))
}
