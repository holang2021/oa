type PiAmount = { piCurrency?: string | null; amount: number }

export function formatPiAmount(amount: number, currency?: string | null) {
  const value = amount.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
  return currency ? `${currency} ${value}` : `${value}（币种待核）`
}

export function piTotals(rows: PiAmount[]) {
  const totals = new Map<string, number>()
  for (const { amount, piCurrency } of rows) {
    if (piCurrency) totals.set(piCurrency, (totals.get(piCurrency) ?? 0) + amount)
  }
  return totals
}

export function formatPiTotals(totals: Map<string, number>) {
  return [...totals.keys()].sort().map(code => formatPiAmount(totals.get(code)!, code)).join(' · ') || '—'
}
