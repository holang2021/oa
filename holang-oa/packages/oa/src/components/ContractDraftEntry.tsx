import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { canDraftDomesticContract, getQuoteById, type Quote } from '../services/quoteService'
import { createDomesticContractDraft, readContractById } from '../services/contractService'

type SaveState =
  | { kind: 'editing'; message?: string }
  | { kind: 'saving' | 'unknown' }
  | { kind: 'checking' | 'unverified'; id: string }
  | { kind: 'saved'; number: string }

function ContractDraft({ quoteId, onCancel }: { quoteId: string; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [source, setSource] = useState<Quote | null>(null)
  const [error, setError] = useState('')
  const [notes, setNotes] = useState('')
  const [save, setSave] = useState<SaveState>({ kind: 'editing' })
  const submitted = useRef(false)
  const busy = save.kind === 'saving' || save.kind === 'checking'

  useEffect(() => {
    dialog.current?.showModal()
    let active = true
    getQuoteById(quoteId).then(quote => {
      if (!active) return
      if (!quote || quote.id !== quoteId || !canDraftDomesticContract(quote)) {
        setError('当前报价不符合起草条件。请返回核对是否为已接受的内销报价。')
      } else {
        setSource(quote)
      }
    }).catch(() => { if (active) setError('读取来源报价失败，未创建合同。请取消后重试。') })
    return () => { active = false }
  }, [quoteId])

  async function verify(id: string, quote: Quote) {
    setSave({ kind: 'checking', id })
    const result = await readContractById(id).catch(() => null)
    const data = result?.data
    if (result?.code === 0 && data?.id === id && data.contractNumber && data.quoteRef === quote.id &&
        data.customerId === quote.customerId && data.salesType === 'INTERNAL' &&
        data.status === 'DRAFT' && data.signedAt === null) {
      setSave({ kind: 'saved', number: data.contractNumber })
    } else {
      setSave({ kind: 'unverified', id })
    }
  }

  async function persist() {
    if (!source || submitted.current || save.kind !== 'editing') return
    submitted.current = true
    setSave({ kind: 'saving' })
    const result = await createDomesticContractDraft({
      quoteRef: source.id, customerId: source.customerId, notes: notes.trim() || undefined,
    }).catch(() => null)
    if (result?.code === 0 && result.data?.id) {
      await verify(result.data.id, source)
    } else if (result && [400, 403, 404, 409, 422].includes(result.code)) {
      submitted.current = false
      setSave({ kind: 'editing', message: result.message || '保存被拒绝，请核对原报价。' })
    } else {
      setSave({ kind: 'unknown' })
    }
  }

  return (
    <dialog ref={dialog} aria-label="起草内销合同" onClose={onCancel}
      onCancel={event => { if (busy) event.preventDefault() }}
      className="m-auto w-full max-w-lg rounded-lg p-5 shadow-xl backdrop:bg-black/40">
      <h2 className="text-lg font-semibold">{save.kind === 'editing' ? '起草内销合同（未保存）' : '内销合同草稿'}</h2>
      <p className="mt-1 text-sm text-gray-500">保存只生成未签署的合同草稿，不确认合同，也不创建订单。</p>
      {error ? <p role="alert" className="my-4 text-sm text-red-600">{error}</p> : !source ? (
        <p role="status" className="my-4 text-sm">正在读取来源报价…</p>
      ) : save.kind === 'editing' || save.kind === 'saving' ? (
        <form className="my-4 space-y-3" onSubmit={event => event.preventDefault()}>
          <label className="block text-sm">来源报价（只读）
            <select className="input" name="quoteRef" value={source.id} disabled>
              <option value={source.id}>{source.code || source.id}</option>
            </select>
          </label>
          <label className="block text-sm">合同客户（只读）
            <select className="input" name="customerId" value={source.customerId} disabled>
              <option value={source.customerId}>{source.customerName || source.customerId}</option>
            </select>
          </label>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt>报价含税金额</dt><dd>¥{source.amount.toLocaleString('zh-CN')}</dd></div>
            <div><dt>报价未税金额</dt><dd>{source.amountWithoutTax == null ? '待核对' : '¥' + source.amountWithoutTax.toLocaleString('zh-CN')}</dd></div>
          </dl>
          <label className="block text-sm">草稿备注（取消后不保留）
            <textarea name="notes" className="input" rows={2} value={notes} disabled={busy} onChange={event => setNotes(event.target.value)} />
          </label>
        </form>
      ) : null}
      {save.kind === 'editing' && save.message && <p role="alert" className="my-3 text-red-600">{save.message}</p>}
      {save.kind === 'saving' && <p role="status">正在保存草稿…</p>}
      {save.kind === 'checking' && <p role="status">正在核对已创建的合同草稿…</p>}
      {save.kind === 'saved' && <p role="status" className="my-4">草稿已保存并核对：{save.number}（未签署）。来源报价：{source?.code || quoteId}；客户：{source?.customerName || source?.customerId}。</p>}
      {save.kind === 'unverified' && <p role="alert" className="my-4">已返回合同 ID：{save.id}，但未核对通过。请重新核对，不要重复保存。</p>}
      {save.kind === 'unknown' && <p role="alert" className="my-4">无法确定草稿是否已创建。请先按来源报价核对合同记录，不要重复保存。</p>}
      <div className="flex gap-2">
        {source && save.kind === 'editing' && <button type="button" className="btn-primary text-sm" onClick={persist}>保存草稿</button>}
        {source && save.kind === 'unverified' && <button type="button" className="btn-secondary text-sm" onClick={() => verify(save.id, source)}>重新核对</button>}
        <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => dialog.current?.close()}>{save.kind === 'editing' ? '取消' : '关闭'}</button>
      </div>
    </dialog>
  )
}

export default function ContractDraftEntry({ quoteId, className }: { quoteId: string; className: string }) {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  if (!user || !['ADMIN', 'MANAGER', 'SALES', 'INTERNAL_SALES', 'INTERNAL_LEAD'].includes(user.role.toUpperCase())) return null
  return (
    <>
      <button type="button" className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>起草合同</button>
      {open && <ContractDraft key={quoteId} quoteId={quoteId} onCancel={() => setOpen(false)} />}
    </>
  )
}
