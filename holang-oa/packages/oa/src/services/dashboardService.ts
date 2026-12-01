// ============================================================
// Dashboard 数据服务 — HOLANG OA
// 封装后端 /api/v1/dashboard 四个真实接口
// ============================================================
import api from './api'

export interface DashCounts {
  customers: number
  opportunities: number
  quotes: number
  contracts: number
  todayFollowUps: number
}

export interface CustomerStatusItem {
  status: string
  count: number
}

export interface OpportunityStageItem {
  stage: string
  count: number
  amount: number
}

export interface RecentCustomer {
  id: string
  companyName: string
  status: string
  createdAt: string
}

export interface DashStats {
  counts: DashCounts
  customerStatusDist: CustomerStatusItem[]
  opportunityStageDist: OpportunityStageItem[]
  recentCustomers: RecentCustomer[]
}

export interface PipelineItem {
  stage: string
  count: number
  amount: number
  weightedAmount: number
}

export interface ActivityItem {
  id: string
  type: string
  content: string
  customerName: string
  userName: string
  createdAt: string
}

export interface ConfirmedSalesRanking {
  basis: 'CONFIRMED_ORDER_NET'
  coverage: 'RECORDED_CONFIRMATIONS_ONLY'
  period: 'week' | 'month' | 'quarter'
  start: string
  end: string
  groups: Array<{ currency: string; rows: Array<{ userId: string; userName: string; confirmedOrderCount: number; netAmount: number }> }>
  pendingReview: number
}

interface PersonalMonthlySales {
  basis: 'CONFIRMED_ORDER_NET'
  coverage: 'RECORDED_CONFIRMATIONS_ONLY'
  actualByCurrency: Record<string, number>
  pendingReview: number
}

export async function getMyMonthlySales() {
  const { code, data } = await api.get<PersonalMonthlySales>('/targets/my/current')
  if (code !== 0 || data?.basis !== 'CONFIRMED_ORDER_NET' || data.coverage !== 'RECORDED_CONFIRMATIONS_ONLY' ||
      !Number.isSafeInteger(data.pendingReview) || data.pendingReview < 0 || !data.actualByCurrency ||
      typeof data.actualByCurrency !== 'object' || Array.isArray(data.actualByCurrency)) throw new Error('Invalid monthly sales response')
  const amounts = Object.entries(data.actualByCurrency).sort(([left], [right]) => left.localeCompare(right))
  if (amounts.some(([currency, amount]) => !/^[A-Z]{3}$/.test(currency) || currency === 'XXX' || currency === 'XTS' ||
      !Number.isFinite(amount) || amount < 0)) throw new Error('Invalid monthly sales amount')
  return { amounts, pendingReview: data.pendingReview }
}

export const dashboardService = {
  getStats: () => api.get<DashStats>('/dashboard/stats'),
  getPipelineSummary: () => api.get<PipelineItem[]>('/dashboard/pipeline-summary'),
  getRecentActivities: () => api.get<ActivityItem[]>('/dashboard/recent-activities'),
  getSalesRanking: () => api.get<ConfirmedSalesRanking>('/dashboard/sales-ranking'),
}
