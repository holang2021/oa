import type { PaginatedData } from './api'
import { getOrders } from './orderService'
import { getPayments } from './paymentService'

async function customerRows<T extends { id: string; customerId: string }>(
  customerId: string, load: (page: number) => Promise<PaginatedData<T>>,
) {
  const rows = new Map<string, T>()
  let expectedTotal: number | undefined
  for (let page = 1; ; page++) {
    const { list, pagination } = await load(page)
    expectedTotal ??= pagination.total
    if (pagination.page !== page || pagination.total !== expectedTotal) throw new Error('核对期间记录已变化')
    for (const row of list) {
      if (row.customerId !== customerId || rows.has(row.id)) throw new Error('客户记录不一致')
      rows.set(row.id, row)
    }
    if (page >= pagination.totalPages) {
      if (rows.size !== expectedTotal) throw new Error('记录未读全')
      return [...rows.values()]
    }
    if (!list.length || rows.size >= expectedTotal) throw new Error('分页结果不一致')
  }
}

export async function getCustomerFinance(customerId: string, salesType: string) {
  const params = { customerId, salesType, pageSize: 100 }
  const [orders, payments] = await Promise.all([
    customerRows(customerId, page => getOrders({ ...params, page }, true)),
    customerRows(customerId, page => getPayments({ ...params, page }, true)),
  ])
  return { orders, payments }
}
