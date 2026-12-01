import type { Order } from './orderService'
import { formatPiAmount, formatPiTotals, piTotals } from './piMoney'

export function orderNetLabel(order: Order, external: boolean) {
  if (order.salesNetAmount == null) return '未税金额待核'
  return external ? formatPiAmount(order.salesNetAmount, order.piCurrency) : `¥${order.salesNetAmount.toLocaleString()}`
}

export function orderNetTotal(orders: Order[], external: boolean) {
  const verified = orders.flatMap(order => order.salesNetAmount == null || (external && !order.piCurrency)
    ? [] : [{ amount: order.salesNetAmount, piCurrency: order.piCurrency }])
  const missing = orders.length - verified.length
  const amount = external ? formatPiTotals(piTotals(verified)) : !verified.length && missing ? '—' :
    `¥${verified.reduce((sum, order) => sum + order.amount, 0).toLocaleString()}`
  return missing ? `${amount}（待核 ${missing} 笔未计）` : amount
}
