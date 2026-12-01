// ============================================================
// 合同 API 服务（内销 INTERNAL）
// ============================================================
import api, { PaginatedData } from './api'

export interface ContractDetail {
  id: string
  contractNumber: string
  customerId: string
  quoteRef: string | null
  salesType: string
  status: string
  signedAt: string | null
  expiresAt: string | null
  notes: string | null
}

export function createDomesticContractDraft(input: { customerId: string; quoteRef: string; notes?: string }) {
  return api.post<{ id: string }>('/contracts', input)
}

export function readContractById(id: string) {
  return api.get<ContractDetail>(`/contracts/${encodeURIComponent(id)}`)
}

export function confirmDomesticContract(id: string) {
  return api.post<ContractDetail>(`/contracts/${encodeURIComponent(id)}/confirm`)
}

// 后端 Prisma 返回的原始合同数据
export interface ContractRaw {
  id: string
  contractNumber?: string | null
  contractNo?: string | null
  customerId?: string | null
  orderId?: string | null
  salesType?: string | null
  status?: string | null
  amount?: number | null
  signedDate?: string | null
  createdAt?: string
}

// 前端使用的合同模型
export interface Contract {
  id: string
  contractNo: string
  customerId: string | null
  orderId: string | null
  salesType: string
  status: string
  amount: number
  signedDate: string
  createdAt: string
}

// 将 Prisma 数据映射为前端兼容格式
export function mapContract(raw: ContractRaw): Contract {
  return {
    id: raw.id,
    contractNo: raw.contractNumber || raw.contractNo || '',
    customerId: raw.customerId ?? null,
    orderId: raw.orderId ?? null,
    salesType: raw.salesType || '',
    status: raw.status || '',
    amount: raw.amount || 0,
    signedDate: raw.signedDate || '',
    createdAt: raw.createdAt || '',
  }
}

// 查询参数
export interface ContractQuery {
  page?: number
  pageSize?: number
  search?: string
  customerId?: string
  salesType?: string
}

// 获取合同列表
export async function getContractPage(params: ContractQuery) {
  const res = await api.get<PaginatedData<ContractRaw>>('/contracts', {
    page: params.page || 1,
    pageSize: params.pageSize || 50,
    search: params.search,
    customerId: params.customerId,
    salesType: params.salesType,
  })
  if (res.code === 0 && res.data) {
    return {
      list: res.data.list.map(mapContract),
      pagination: res.data.pagination,
    }
  }
  throw new Error(res.message || '读取合同失败')
}

export async function getContracts(params: ContractQuery = {}) {
  return getContractPage(params).catch(() => ({
    list: [], pagination: { page: 1, pageSize: 50, total: 0, totalPages: 0 },
  }))
}

export function isEffectiveDomesticContract(contract: Contract, customerId: string) {
  return contract.customerId === customerId && contract.salesType.toUpperCase() === 'INTERNAL' &&
    (contract.status === 'CONFIRMED' || contract.status === 'ACTIVE')
}

export async function getDomesticOrderContracts(customerId: string) {
  const contracts: Contract[] = []
  for (let page = 1; ; page++) {
    const result = await getContractPage({ customerId, salesType: 'INTERNAL', page, pageSize: 100 })
    contracts.push(...result.list.filter(contract => isEffectiveDomesticContract(contract, customerId)))
    if (page >= result.pagination.totalPages || !result.list.length) return contracts
  }
}
