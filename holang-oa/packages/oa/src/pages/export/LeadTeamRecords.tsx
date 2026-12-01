import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../../services/api'
import { getCurrentRole } from '../../services/rbacStore'

type TeamRecord = {
  id: string; companyName?: string; customerCode?: string; orderCode?: string; status?: string; country?: string;
  industry?: string; website?: string; address?: string; orderDate?: string; piCurrency?: string; salesNetAmount?: number | null;
  customer?: { companyName: string }; contacts?: { id: string; name: string; phone?: string; email?: string }[];
}
type Page = { list: TeamRecord[]; pagination: { totalPages: number } }

export default function LeadTeamRecords({ kind }: { kind: 'orders' | 'customers' }) {
  const { id } = useParams()
  return <Records key={kind + ':' + (id || '')} kind={kind} id={id} />
}

function Records({ kind, id }: { kind: 'orders' | 'customers'; id?: string }) {
  const orders = kind === 'orders'
  const [rows, setRows] = useState<TeamRecord[]>([])
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(0)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setRows([]); setSelected('')
    async function load() {
      if (id) {
        const result = await api.get<TeamRecord>(`/${kind}/${encodeURIComponent(id)}`)
        if (!active) return
        if (result.code !== 0 || result.data?.id !== id) throw new Error(result.message || '无法读取团队记录')
        setRows([result.data])
      } else {
        const result = await api.get<Page>(`/${kind}`, { page, pageSize: 25, salesType: 'EXTERNAL' })
        if (!active) return
        if (result.code !== 0 || !Array.isArray(result.data?.list)) throw new Error(result.message || '无法读取团队记录')
        setRows(result.data.list); setPages(result.data.pagination.totalPages)
      }
    }
    load().catch(err => { if (active) setError(err.message) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [kind, id, page, revision])

  async function confirmOrder(order: TeamRecord) {
    if (saving || selected !== order.id) return
    setSaving(true)
    try {
      const result = await api.post<{ id: string; status: string }>(`/orders/${encodeURIComponent(order.id)}/first-confirmation`, {})
      if (result.code !== 0 || result.data?.id !== order.id || result.data.status !== 'confirmed') {
        setError(result.message || '未收到确认结果，请刷新并核对订单。'); return
      }
      setRevision(value => value + 1)
    } finally { setSaving(false); setSelected('') }
  }

  const title = orders ? '团队外销订单' : '团队外销客户'
  return <section className="space-y-4">
    <h1 className="text-xl font-bold">{title}{id ? '详情' : ''}</h1>
    <p className="text-sm text-gray-500">仅显示本人及有效直属下属名下的外销记录。</p>
    {id && <Link className="text-brand-600" to={`/export/${kind}`}>返回列表</Link>}
    {error && <p role="alert">{error} <button onClick={() => setRevision(value => value + 1)}>刷新</button></p>}
    {loading && <p>正在读取…</p>}
    {!loading && !error && !rows.length && <p>暂无团队记录。</p>}
    {rows.map(row => {
      const amount = row.piCurrency && row.salesNetAmount != null ? `${row.piCurrency} ${row.salesNetAmount.toLocaleString('zh-CN')}` : '待核'
      const status = row.status?.toLowerCase()
      return <article key={row.id} className="card space-y-2" aria-label={row.orderCode || row.companyName}>
        <div className="font-medium">{orders ? row.orderCode || row.id : row.companyName}</div>
        {orders ? <p>{row.customer?.companyName} · {status === 'pending' ? '待确认' : status === 'confirmed' ? '已确认' : row.status} · 未税 {amount}</p> :
          <p>{[row.customerCode,row.country,row.industry].filter(Boolean).join(' · ')}</p>}
        {!id && <Link className="text-brand-600" to={`/export/${kind}/${row.id}`}>查看详情</Link>}
        {id && !orders && <><p>{row.address} {row.website}</p>{row.contacts?.map(contact =>
          <p key={contact.id}>{[contact.name,contact.phone,contact.email].filter(Boolean).join(' · ')}</p>)}</>}
        {orders && status === 'pending' && amount !== '待核' && getCurrentRole()?.actionPermissions.includes('approve') &&
          (selected !== row.id ? <button className="btn-secondary" disabled={saving} onClick={() => setSelected(row.id)}>首次确认</button> :
          <div><p>确认 {row.orderCode} 的未税业绩 {amount}？本月将按首次确认时间入账。</p>
            <button className="btn-primary" disabled={saving} onClick={() => confirmOrder(row)}>确认此订单</button>
            <button className="btn-secondary" disabled={saving} onClick={() => setSelected('')}>取消</button></div>)}
      </article>
    })}
    {!id && pages > 1 && <div className="flex gap-2"><button disabled={page <= 1 || saving} onClick={() => setPage(page - 1)}>上一页</button>
      <span>{page} / {pages}</span><button disabled={page >= pages || saving} onClick={() => setPage(page + 1)}>下一页</button></div>}
  </section>
}
