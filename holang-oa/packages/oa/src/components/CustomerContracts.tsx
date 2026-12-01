import { useEffect, useState } from 'react'
import { getContractPage, readContractById, type Contract, type ContractDetail } from '../services/contractService'
import { getQuoteById, type Quote } from '../services/quoteService'
import { useAuth } from '../contexts/AuthContext'
import ContractConfirmation from './ContractConfirmation'

const statusLabels: Record<string, string> = {
  DRAFT: '草稿', CONFIRMED: '已确认', ACTIVE: '已生效', EXPIRED: '已过期', TERMINATED: '已终止',
}
const signedTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function ContractView({ selected, customerId, customerName, onBack, onRead }: {
  selected: Contract; customerId: string; customerName: string; onBack: () => void; onRead: (contract: ContractDetail) => void
}) {
  const { user } = useAuth()
  const canConfirm = !!user && ['ADMIN', 'MANAGER', 'INTERNAL_LEAD'].includes(user.role.toUpperCase())
  const [detail, setDetail] = useState<{ contract: ContractDetail; quote: Quote | null } | null>(null)
  const [statusPending, setStatusPending] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    async function load() {
      const { code, data } = await readContractById(selected.id)
      if (!active) return
      if (code !== 0 || !data || data.id !== selected.id || data.customerId !== customerId ||
          data.salesType !== 'INTERNAL' || data.contractNumber !== selected.contractNo) {
        setError(true)
        return
      }
      const quote = data.quoteRef ? await getQuoteById(data.quoteRef).catch(() => null) : null
      if (active) setDetail({ contract: data, quote: quote && quote.id === data.quoteRef &&
        quote.customerId === customerId && quote.salesType === 'INTERNAL' ? quote : null })
    }
    load().catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [selected, customerId])

  const signedAt = detail?.contract.signedAt ? new Date(detail.contract.signedAt) : null
  return <section aria-label={canConfirm ? '内销合同详情' : '合同只读详情'} className="card space-y-3">
    <h3 className="font-semibold">{canConfirm ? '内销合同详情' : '合同详情（只读）'}</h3>
    {error ? <p role="alert">无法核对所选合同与当前客户，请返回列表后重试。</p>
      : !detail ? <p role="status">正在读取合同…</p>
      : <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt>合同编号</dt><dd>{detail.contract.contractNumber}</dd></div>
        <div><dt>客户</dt><dd>{customerName}</dd></div>
        <div><dt>合同状态</dt><dd>{statusPending ? '待核对' : statusLabels[detail.contract.status] || detail.contract.status || '待核对'}</dd></div>
        <div><dt>签署时间</dt><dd>{statusPending ? '待核对' : signedAt && Number.isFinite(signedAt.getTime())
          ? <time dateTime={signedAt.toISOString()}>{signedTimeFormat.format(signedAt)}（北京时间）</time>
          : detail.contract.signedAt ? '待核对' : detail.contract.status === 'DRAFT' && detail.contract.signedAt === null ? '未签署' : '未记录'}</dd></div>
        <div><dt>来源报价</dt><dd>{detail.quote?.code || (detail.contract.quoteRef ? '报价编号未核实' : '未关联报价')}</dd></div>
        <div><dt>合同备注</dt><dd className="whitespace-pre-wrap break-words">{detail.contract.notes || '无'}</dd></div>
        {detail.quote && <>
          <div><dt>来源报价含税金额</dt><dd>¥{detail.quote.amount.toLocaleString('zh-CN')}</dd></div>
          <div><dt>来源报价未税金额</dt><dd>{detail.quote.amountWithoutTax == null ? '待核对' : '¥' + detail.quote.amountWithoutTax.toLocaleString('zh-CN')}</dd></div>
        </>}
      </dl>}
    {canConfirm && !error && detail && <ContractConfirmation contract={detail.contract} customerName={customerName} quote={detail.quote}
      onPending={() => setStatusPending(true)}
      onRead={contract => { setDetail({ ...detail, contract }); setStatusPending(false); onRead(contract) }} />}
    <button type="button" className="btn-secondary text-sm" onClick={onBack}>返回合同列表</button>
  </section>
}

export default function CustomerContracts({ customerId, customerName, onStatusRead }: {
  customerId: string; customerName: string; onStatusRead: (contract: ContractDetail) => void
}) {
  const [number, setNumber] = useState('')
  const [query, setQuery] = useState({ search: '', page: 1 })
  const [selected, setSelected] = useState<Contract | null>(null)
  const [result, setResult] = useState<{ list: Contract[]; pages: number } | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    setError(false)
    setResult(null)
    getContractPage({ customerId, salesType: 'INTERNAL', pageSize: 20, ...query }).then(({ list, pagination }) => {
      if (active) setResult({ list: list.filter(contract => contract.customerId === customerId &&
        contract.salesType === 'INTERNAL'), pages: pagination.totalPages })
    }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [customerId, query])

  if (selected) return <ContractView selected={selected} customerId={customerId} customerName={customerName} onBack={() => setSelected(null)}
    onRead={record => {
      setResult(current => current && { ...current, list: current.list.map(item => item.id === record.id ? { ...item, status: record.status } : item) })
      onStatusRead(record)
    }} />
  return <section aria-label="客户合同列表" className="space-y-3">
    <form className="flex gap-2" onSubmit={event => { event.preventDefault(); setQuery({ search: number.trim(), page: 1 }) }}>
      <input className="input text-sm" aria-label="合同编号" placeholder="输入合同编号" value={number} onChange={event => setNumber(event.target.value)} />
      <button type="submit" className="btn-secondary shrink-0 text-sm">查询合同</button>
    </form>
    {error ? <p role="alert">合同列表读取失败，请重新查询。</p> : !result ? <p role="status">正在读取合同…</p>
      : result.list.length === 0 ? <p>没有匹配的合同</p> : result.list.map(contract => (
        <button type="button" key={contract.id} className="card flex w-full items-center justify-between text-left"
          onClick={() => setSelected(contract)}>
          <span>{contract.contractNo || contract.id}</span><span>{statusLabels[contract.status] || contract.status || '待核对'}</span>
        </button>
      ))}
    {result && result.pages > 1 && <div className="flex items-center gap-2 text-sm">
      <button type="button" disabled={query.page <= 1} onClick={() => setQuery({ ...query, page: query.page - 1 })}>上一页</button>
      <span>{query.page} / {result.pages}</span>
      <button type="button" disabled={query.page >= result.pages} onClick={() => setQuery({ ...query, page: query.page + 1 })}>下一页</button>
    </div>}
  </section>
}
