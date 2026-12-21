export function summarizeCsv(csv: string): { totalRows: number; revenue: number } {
  const lines = csv.trim().split('\n').slice(1)
  let revenue = 0
  for (const line of lines) {
    const [, amount] = line.split(',')
    revenue += Number(amount ?? 0)
  }
  return { totalRows: lines.length, revenue: Number(revenue.toFixed(2)) }
}
