import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { usePrintPreview } from '../../components/PrintPreview'
import { initBankAccounts } from '../../services/bankAccountStore'
import { convertToCNY, getCurrencyById, initCurrencies } from '../../services/currencyStore'
import { getPiById, getPiPage } from '../../services/piService'
import { buildPiPrintData, formFromSavedPi, money } from '../../services/piPrint'

const labels: Record<string, string> = { DRAFT: '草稿', CONFIRMED: '已确认', CANCELLED: '已撤销' }

export default function ProformaInvoices() {
  const nav = useNavigate()
  const [kw, setKw] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  return <div className="space-y-4">
    <form className="card flex flex-wrap gap-3 items-center" onSubmit={event => {
      event.preventDefault(); setSearch(kw.trim()); setPage(1); setRevision(value => value + 1)
    }}>
      <input value={kw} onChange={event => setKw(event.target.value)} placeholder="搜索 PI 编号或客户" className="input text-sm flex-1" />
      <select aria-label="PI 状态" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }} className="input text-sm w-40">
        <option value="">全部状态</option>
        {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button type="submit" className="btn btn-outline text-sm">查询</button>
      <button type="button" onClick={() => nav('/export/proforma-invoices/new')} className="btn btn-primary text-sm">+ 新建 PI</button>
    </form>
    <Results key={JSON.stringify([search, status, page, revision])} {...{ search, status, page, setPage }} />
  </div>
}

function Results({ search, status, page, setPage }: { search: string; status: string; page: number; setPage: (page: number) => void }) {
  const nav = useNavigate()
  const { openPreview, PrintPreviewComponent } = usePrintPreview()
  const [result, setResult] = useState<Awaited<ReturnType<typeof getPiPage>> | null>(null)
  const [error, setError] = useState('')
  const [printing, setPrinting] = useState('')
  const [ratesReady, setRatesReady] = useState(false)
  const version = useRef(0)
  useEffect(() => {
    let current = true
    getPiPage({ search, status, page, pageSize: 20 }).then(data => { if (current) setResult(data) })
      .catch(() => { if (current) setError('PI 列表读取失败或无权访问，请重新查询') })
    initCurrencies().then(() => { if (current) setRatesReady(true) })
    return () => { current = false; version.current++ }
  }, [search, status, page])

  async function preview(id: string) {
    const request = ++version.current
    setPrinting(id); setError('')
    try {
      const [pi] = await Promise.all([getPiById(id), initBankAccounts(true), initCurrencies()])
      if (version.current !== request) return
      openPreview('tpl-pi-print', buildPiPrintData(formFromSavedPi(pi, id)))
    } catch (failure) {
      if (version.current === request) setError(failure instanceof Error ? failure.message : 'PI 未能读取，不能打印')
    } finally {
      if (version.current === request) setPrinting('')
    }
  }

  return <>
    {PrintPreviewComponent}
    {error && <div role="alert" className="card text-red-700">{error}</div>}
    {!result && !error && <div className="card text-gray-500">正在读取 PI…</div>}
    {result && <div className="card space-y-3 overflow-x-auto">
      <div className="text-sm">符合条件：{result.pagination.total} 张 PI。人民币折算仅供内部参考，不进入 PDF。</div>
      <table className="w-full text-sm"><thead><tr className="text-left text-xs text-gray-500 border-b">
        {['PI 编号', '客户', '原币金额', '人民币（内部参考）', '状态', '操作'].map(label => <th key={label} className="py-2">{label}</th>)}
      </tr></thead><tbody>
        {result.list.map(pi => <tr key={pi.id} className="border-b">
          <td className="py-2">{pi.piNo}</td><td>{pi.customerName}</td>
          <td>{pi.currency || '币种未记录'} {money(pi.amount)}</td>
          <td>{ratesReady && pi.currency && getCurrencyById(pi.currency) ? '¥' + money(convertToCNY(pi.amount, pi.currency)) : '—'}</td>
          <td>{labels[pi.status] || pi.status}</td>
          <td className="space-x-2">
            <button onClick={() => nav(`/export/proforma-invoices/${encodeURIComponent(pi.id)}/edit`)} className="text-brand-600">编辑</button>
            <button disabled={!!printing} onClick={() => preview(pi.id)} className="text-brand-600">{printing === pi.id ? '读取中…' : '预览 PDF'}</button>
          </td>
        </tr>)}
        {!result.list.length && <tr><td colSpan={6} className="py-6 text-center">没有符合条件的 PI</td></tr>}
      </tbody></table>
      <div className="flex items-center gap-3 text-sm">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
        <span>第 {page} 页</span>
        <button disabled={page >= result.pagination.totalPages} onClick={() => setPage(page + 1)}>下一页</button>
      </div>
    </div>}
  </>
}
