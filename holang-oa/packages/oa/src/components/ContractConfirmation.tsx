import { useRef, useState } from 'react'
import { confirmDomesticContract, readContractById, type ContractDetail } from '../services/contractService'
import type { Quote } from '../services/quoteService'

type Props = { contract: ContractDetail; customerName: string; quote: Quote | null; onPending: () => void; onRead: (contract: ContractDetail) => void }

export default function ContractConfirmation({ contract, customerName, quote, onPending, onRead }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const submitted = useRef(false)
  const expectedTime = useRef<string | null>(null)
  const [phase, setPhase] = useState<'idle' | 'busy' | 'unverified' | 'checked'>('idle')
  const [notice, setNotice] = useState('')
  const eligible = () => contract.salesType === 'INTERNAL' && contract.status === 'DRAFT' &&
    contract.signedAt === null && (contract.expiresAt === null || Date.parse(contract.expiresAt) > Date.now()) &&
    !!quote && quote.id === contract.quoteRef && quote.customerId === contract.customerId && quote.status === 'ACCEPTED'
  const sameRecord = (record: ContractDetail) => record.id === contract.id && record.contractNumber === contract.contractNumber &&
    record.customerId === contract.customerId && record.salesType === 'INTERNAL' && record.quoteRef === contract.quoteRef

  async function verify() {
    setPhase('busy')
    setNotice('')
    const read = await readContractById(contract.id).catch(() => null)
    const record = read?.data
    if (!record || read?.code !== 0 || !sameRecord(record) || (expectedTime.current !== null &&
        (record.status !== 'CONFIRMED' || record.signedAt !== expectedTime.current)) ||
        (record.status === 'CONFIRMED' && !Number.isFinite(Date.parse(record.signedAt || '')))) {
      setPhase('unverified')
      setNotice('尚未核实确认结果，请重新核对。重新核对只读取合同，不会再次提交。')
    } else {
      onRead(record)
      setPhase('checked')
      setNotice(record.status === 'CONFIRMED' ? '已回读核对：合同已确认。' : '回读结果：合同未确认，请核对当前状态和有效期。')
    }
    dialog.current?.close()
  }

  async function submit() {
    if (submitted.current) return
    if (!eligible()) {
      dialog.current?.close()
      setNotice('当前合同已不满足签署条件，未提交确认。')
      return
    }
    submitted.current = true
    setPhase('busy')
    onPending()
    const response = await confirmDomesticContract(contract.id).catch(() => null)
    const receipt = response?.data
    if (response?.code === 0 && receipt && sameRecord(receipt) && receipt.status === 'CONFIRMED') expectedTime.current = receipt.signedAt
    await verify()
  }

  if (phase === 'idle' && !eligible() && !notice) {
    return contract.status === 'DRAFT' ? <p className="text-sm text-gray-500">不能确认：须为有效、未签署的草稿，且来源报价已核实为该客户接受的内销报价。</p> : null
  }
  return <>
    {phase === 'idle' && eligible() && <button type="button" className="btn-primary text-sm" onClick={() => dialog.current?.showModal()}>确认合同</button>}
    {notice && <p role={phase === 'unverified' ? 'alert' : 'status'}>{notice}</p>}
    {phase === 'unverified' && <button type="button" className="btn-secondary text-sm" onClick={verify}>重新核对</button>}
    <dialog ref={dialog} aria-label="核对合同签署" onCancel={event => { if (phase === 'busy') event.preventDefault() }}
      className="m-auto w-full max-w-lg space-y-3 rounded-lg p-5 shadow-xl backdrop:bg-black/40">
      <h3 className="text-lg font-semibold">确认这份内销合同？</h3>
      <dl className="space-y-1 text-sm">
        <div><dt>合同编号</dt><dd>{contract.contractNumber}</dd></div>
        <div><dt>客户</dt><dd>{customerName}</dd></div>
        <div><dt>来源报价</dt><dd>{quote?.code || contract.quoteRef}</dd></div>
        <div><dt>有效期至</dt><dd>{contract.expiresAt ? new Date(contract.expiresAt).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai'}) + '（北京时间）' : '未设置截止时间'}</dd></div>
      </dl>
      <p className="text-sm">提交后，未签署草稿将变为已确认，并登记签署时间和操作人。不创建订单，不计业绩。</p>
      <div className="flex gap-2">
        <button type="button" autoFocus disabled={phase === 'busy'} className="btn-secondary text-sm" onClick={() => dialog.current?.close()}>取消</button>
        <button type="button" disabled={phase === 'busy'} className="btn-primary text-sm" onClick={submit}>{phase === 'busy' ? '正在核对…' : '确认并登记签署'}</button>
      </div>
    </dialog>
  </>
}
