import { useState, useEffect } from 'react'
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import { Search, Filter, ChevronDown, Eye, Phone, Mail } from 'lucide-react'
import { getLeads } from '../services/leadService'

const STATUS_MAP: Record<string, string> = {
  PENDING: '未联系',
  CONTACTED: '跟进中',
  IN_PROGRESS: '跟进中',
  CONVERTED: '转客户',
  INVALID: '无效',
}

function getStatusLabel(status: string): string {
  return STATUS_MAP[status] || status
}

export default function LeadPool() {
  const nav = useNavigate()
  const location = useLocation()
  const isExportRoute = location.pathname.startsWith('/export')
  const basePath = isExportRoute ? '/export' : '/domestic'
  const salesType = isExportRoute ? 'EXTERNAL' : 'INTERNAL'
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'mine' ? 'mine' : 'pool'
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [showFilter, setShowFilter] = useState(false)
  const key = JSON.stringify([view, salesType, page, search, statusFilter])
  const [result, setResult] = useState<{ key: string; data?: Awaited<ReturnType<typeof getLeads>> }>()
  const loading = result?.key !== key
  const data = !loading ? result?.data : undefined
  const error = !loading && !data ? '加载线索失败' : ''

  useEffect(() => {
    let active = true
    getLeads({ view, page, pageSize: 20, salesType, search, status: statusFilter }).then(response => {
      if (!active) return
      const last = Math.max(1, response.pagination.totalPages)
      if (page > last) setPage(last)
      else setResult({ key, data: response })
    }).catch(() => { if (active) setResult({ key }) })
    return () => { active = false }
  }, [view, salesType, page, search, statusFilter, key])

  const getStatusColor = (status: string) => {
    const label = getStatusLabel(status)
    if (label === '未联系') return 'bg-gray-100 text-gray-700'
    if (label === '跟进中') return 'bg-blue-100 text-blue-700'
    if (label === '转客户') return 'bg-green-100 text-green-700'
    if (label === '无效') return 'bg-red-100 text-red-700'
    return 'bg-gray-100 text-gray-700'
  }

  const count = (label: string) => data?.statusCounts.reduce((sum, row) => sum + (getStatusLabel(row.status) === label ? row.count : 0), 0) ?? '—'

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">{isExportRoute ? '外销' : '内销'}线索</h1>
          <p className="text-xs text-gray-500 mt-1">{view === 'mine' ? '仅显示由本人负责的线索。' : '仅显示本销售域尚未分配负责人的线索。'}</p>
        </div>
      </div>

      <div className="flex gap-2">
        {(['mine', 'pool'] as const).map(tab => (
          <button key={tab} aria-pressed={view === tab} className={view === tab ? 'btn-primary' : 'btn-secondary'}
            onClick={() => { setPage(1); setParams({ view: tab }) }}>{tab === 'mine' ? '我的线索' : '线索公海'}</button>
        ))}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="card-sm"><p className="text-xs text-gray-500">当前结果总数</p><p className="text-lg font-bold">{data?.pagination.total ?? '—'}</p></div>
        <div className="card-sm"><p className="text-xs text-gray-500">未联系</p><p className="text-lg font-bold text-gray-600">{count('未联系')}</p></div>
        <div className="card-sm"><p className="text-xs text-gray-500">跟进中</p><p className="text-lg font-bold text-blue-600">{count('跟进中')}</p></div>
        <div className="card-sm"><p className="text-xs text-gray-500">无效</p><p className="text-lg font-bold text-red-600">{count('无效')}</p></div>
      </div>

      {/* Filters */}
      <div className="card flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={e => { setPage(1); setSearch(e.target.value) }}
            placeholder="搜索客户名称、联系人、编号、手机号..."
            className="input text-sm pl-9"
          />
        </div>
        <button onClick={() => setShowFilter(!showFilter)} className="btn-ghost flex items-center gap-2">
          <Filter size={16} /> 筛选 <ChevronDown size={14} className={`transition-transform ${showFilter ? 'rotate-180' : ''}`} />
        </button>
        {showFilter && (
          <div className="flex gap-2 flex-wrap">
            {['', '未联系', '跟进中', '转客户', '无效'].map(s => (
              <button
                key={s}
                onClick={() => { setPage(1); setStatusFilter(s) }}
                className={`px-3 py-1 rounded-full text-xs ${statusFilter === s ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-600'}`}
              >
                {s || '全部状态'}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* List */}
      <div className="card overflow-x-auto">
        {loading && <div className="text-center py-8 text-gray-400">加载中...</div>}
        {error && <div className="text-center py-8 text-red-500">{error}</div>}
        {!loading && !error && (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 border-b">
                <th className="py-2">线索编号</th>
                <th className="py-2">客户名称</th>
                <th className="py-2">联系人</th>
                <th className="py-2">手机</th>
                <th className="py-2">来源</th>
                <th className="py-2">状态</th>
                <th className="py-2">录入日期</th>
                <th className="py-2">操作</th>
              </tr>
            </thead>
            <tbody>
              {data?.list.map(l => (
                <tr key={l.id} className="border-b hover:bg-gray-50">
                  <td className="py-2 font-mono text-xs">{l.code || '-'}</td>
                  <td className="py-2 font-medium">{l.customerName || '-'}</td>
                  <td className="py-2">{l.contactName || '-'}</td>
                  <td className="py-2 font-mono text-xs">{l.phone || '-'}</td>
                  <td className="py-2 text-gray-600">{l.source || '-'}</td>
                  <td className="py-2">
                    <span className={`px-2 py-0.5 rounded-full text-xs ${getStatusColor(l.status)}`}>{getStatusLabel(l.status)}</span>
                  </td>
                  <td className="py-2 text-gray-500">{l.createdAt ? l.createdAt.slice(0, 10) : '-'}</td>
                  <td className="py-2">
                    <div className="flex gap-2">
                      <button onClick={() => nav(`${basePath}/leads/${l.id}?view=${view}`)} className="text-brand-600 hover:text-brand-800" title="查看详情"><Eye size={14} /></button>
                      {l.phone && (
                        <a href={`tel:${l.phone}`} className="text-gray-600 hover:text-gray-800" title="拨打电话"><Phone size={14} /></a>
                      )}
                      {l.email && (
                        <a href={`mailto:${l.email}`} className="text-gray-600 hover:text-gray-800" title="发送邮件"><Mail size={14} /></a>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data?.list.length === 0 && (
          <div className="text-center py-8 text-gray-400">
            <p className="text-lg mb-2">📋</p>
            <p>{search || statusFilter ? '没有匹配的线索' : view === 'mine' ? '暂无本人负责的线索' : '本域公海暂无线索'}</p>
          </div>
        )}
      </div>
      {data && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <button className="btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span>第 {page}/{data.pagination.totalPages} 页</span>
          <button className="btn-secondary" disabled={page >= data.pagination.totalPages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      )}
    </div>
  )
}
