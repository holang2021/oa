import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { submitExportSalesDraft, getExportHandoffSource, type ExportHandoffSource } from '../../services/orderService'
import { useAuth } from '../../contexts/AuthContext'

const opportunities = '/export/opportunities'

type Submission = { submissionId: string; piId: string; customerId: string; amount: number; date: string; currency: string }

function restoreSubmission(key: string): { draft: Submission | null; blocked: boolean } {
  try {
    const raw = sessionStorage.getItem(key)
    if (raw === null) return { draft: null, blocked: false }
    const draft = JSON.parse(raw)
    if (typeof draft?.submissionId !== 'string' || !draft.submissionId || typeof draft.piId !== 'string' || !draft.piId ||
        typeof draft.customerId !== 'string' || !draft.customerId || typeof draft.date !== 'string' || !draft.date ||
        typeof draft.currency !== 'string' || !Number.isFinite(draft.amount) || draft.amount <= 0) throw new Error()
    return { draft, blocked: false }
  } catch { return { draft: null, blocked: true } }
}

export default function ExportSalesDraft() {
  const [params] = useSearchParams()
  const { user } = useAuth()
  const id = params.get('opportunityId')
  const key = JSON.stringify(['oa.export-order.v1', user?.id, id])
  return id && user?.id ? <Draft key={key} storageKey={key} sourceId={id} /> : <Link to={opportunities}>请从本人的外销商机转订单</Link>
}

function Draft({ sourceId, storageKey }: { sourceId: string; storageKey: string }) {
  const navigate = useNavigate()
  const [recovery, setRecovery] = useState(() => restoreSubmission(storageKey))
  const original = recovery.draft
  const [source, setSource] = useState<ExportHandoffSource | null>(null)
  const [piId, setPiId] = useState(original?.piId ?? '')
  const [amount, setAmount] = useState(original ? String(original.amount) : '')
  const [date, setDate] = useState(() => original?.date ?? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(false)
  const currency = original?.currency ?? source?.invoices.find(invoice => invoice.id === piId)?.currency
  const locked = saving || !!original || recovery.blocked
  useEffect(() => {
    let active = true
    mounted.current = true
    getExportHandoffSource(sourceId).then(result => { if (active) setSource(result) })
      .catch(() => { if (active) setError('无法核实本人商机，请返回商机列表重试。') })
    return () => { active = false; mounted.current = false }
  }, [sourceId])

  async function save() {
    const net = Number(amount)
    if (!source || !currency || !Number.isFinite(net) || net <= 0 || !date || pending.current || recovery.blocked) return
    pending.current = true
    setSaving(true)
    setError('')
    try {
      let draft = original
      if (!draft) {
        try {
          draft = { submissionId: crypto.randomUUID(), piId, customerId: source.customer.id, amount: net, date, currency }
          sessionStorage.setItem(storageKey, JSON.stringify(draft))
        } catch {
          setError('无法生成或保留提交编号，本次未发送。请使用支持安全存储的浏览器和 HTTPS 或本机地址。')
          return
        }
        setRecovery({ draft, blocked: false })
      }
      const result = await submitExportSalesDraft({ submissionId: draft.submissionId, customerId: draft.customerId, opportunityId: source.id, piId: draft.piId,
        amount: draft.amount, amountWithoutTax: draft.amount, taxRate: 0, orderDate: draft.date, status: 'pending' })
      if (!mounted.current) return
      if (!original && [400, 403, 404].includes(result.code)) {
        sessionStorage.removeItem(storageKey)
        setRecovery({ draft: null, blocked: false })
        setError(result.message || '建单被拒绝，请返回核对来源商机和 PI。')
        return
      }
      if ([400, 403, 404, 409].includes(result.code)) {
        setError('无法核对原提交，请让经办人核对原单和商机归属，不要另行重复建单。')
        return
      }
      if (result.code !== 0 || !result.data?.id || result.data.status !== 'pending') throw new Error()
      sessionStorage.removeItem(storageKey)
      navigate(opportunities)
    } catch {
      setError('尚未收到有效回执。请在本标签页重试原提交，不要另开一单。')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return <section className="card space-y-4">
    <Link to={opportunities} className="text-brand-600">返回本人外销商机</Link>
    <h1 className="text-xl font-bold">新建待确认订单</h1>
    {error && <p role="alert">{error}</p>}
    {recovery.blocked && <p role="alert">无法安全读取原提交，已停止建单。请先让经办人核对原单。</p>}
    {original && !saving && <p role="status">本标签页保留了原提交，重试不会多建一单。若关闭标签页或换设备，请先让经办人核单。</p>}
    {!source ? !error && <p>正在核实本人商机…</p> : <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save() }}>
      <p>来源商机：{source.name}</p>
      <div><label htmlFor="order-customer">客户</label>
        <select id="order-customer" className="input" disabled value={source.customer.id}>
          <option value={source.customer.id}>{source.customer.companyName}</option>
        </select></div>
      <div><label htmlFor="order-pi">该客户已确认的外销 PI</label>
        <select id="order-pi" className="input" value={piId} required disabled={locked} onChange={event => { setPiId(event.target.value); setAmount('') }}>
          <option value="">{source.invoices.length ? '请选择 PI' : '该客户暂无已确认的 PI'}</option>
          {source.invoices.map(invoice => <option key={invoice.id} value={invoice.id} disabled={!invoice.currency}>{invoice.piNo || invoice.id} · {invoice.currency || '币种待核'}</option>)}
        </select></div>
      <div><label htmlFor="order-net">本单未税金额（PI 原币：{currency || '待核'}）</label>
        <input id="order-net" type="number" className="input" min="0" step="any" required disabled={!currency || locked}
          placeholder="请输入未税合同金额" value={amount} onChange={event => setAmount(event.target.value)} /></div>
      <div><label htmlFor="order-date">下单日期</label>
        <input id="order-date" className="input" type="date" required disabled={locked} value={date} onChange={event => setDate(event.target.value)} /></div>
      <p>保存后为待确认，不计入业绩；由经办人首次确认后计入。</p>
      <button type="submit" className="btn-primary" disabled={recovery.blocked || saving || !currency || !(Number(amount) > 0) || !date}>{saving ? '保存中…' : original ? '重试原提交' : '保存'}</button>
    </form>}
  </section>
}
