import { getCurrencyById } from './currencyStore'
import { buildBankPrintData, getBankAccountForExport, missingBankFields } from './bankAccountStore'
import type { PiItem, SavedPiDetail } from './piService'

export interface PiForm {
  piCode: string
  customerId: string
  customerName: string
  // 买方抬头资料（打印件 To / Address / CONTACT / Tel. / E-mail）：
  // 选客户时从客户资料初始化，之后销售可在本单据直接改，随 PI 的 notes 一起保存。
  // 不强制同步回客户资料、不永久引用（LOCKED 总纲第 5 条）。
  buyerAddress: string
  buyerAttn: string
  buyerTel: string
  buyerEmail: string
  quotationId: string
  piDate: string
  validityDays: number
  status: string
  currency: string
  totalAmount: number
  items: PiItem[]
  paymentTerms: string
  deliveryTerms: string
  deliveryDate: string
  signedAt: string
  notes: string
}

export const money = (n: number) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const NOTE_PREFIX = {
  paymentTerms: '付款条款: ',
  deliveryTerms: '交货条款: ',
  deliveryDate: '交货期: ',
  buyerAddress: '买方地址: ',
  buyerAttn: '买方联系人: ',
  buyerTel: '买方电话: ',
  buyerEmail: '买方邮箱: ',
} as const

function parseNotes(raw?: string | null) {
  const text = raw || ''
  // 新版按换行分（自由备注里的分号原样保留）；仅旧版那种「一整行用；连接」才退回按分号切。
  const lines = (text.includes('\n') ? text.split('\n') : text.split('；')).map(s => s.trim()).filter(Boolean)
  const pick = (p: string) => {
    const line = lines.find(l => l.startsWith(p))
    return line ? line.slice(p.length).trim() : ''
  }
  const prefixes = Object.values(NOTE_PREFIX) as string[]
  const free = lines.filter(l => !prefixes.some(p => l.startsWith(p))).join('\n')
  return {
    paymentTerms: pick(NOTE_PREFIX.paymentTerms),
    deliveryTerms: pick(NOTE_PREFIX.deliveryTerms),
    deliveryDate: pick(NOTE_PREFIX.deliveryDate),
    buyerAddress: pick(NOTE_PREFIX.buyerAddress),
    buyerAttn: pick(NOTE_PREFIX.buyerAttn),
    buyerTel: pick(NOTE_PREFIX.buyerTel),
    buyerEmail: pick(NOTE_PREFIX.buyerEmail),
    notes: free,
  }
}

// 返回空串而不是 undefined：编辑时清空条款/备注也要能写回库，否则后端会把「没传」当成「不修改」。
export function buildNotes(f: PiForm): string {
  const parts: string[] = []
  // (v || '') 兼容老单据 / 尚未带新字段的对象，避免 undefined.trim() 抛错
  if ((f.paymentTerms || '').trim()) parts.push(NOTE_PREFIX.paymentTerms + f.paymentTerms.trim())
  if ((f.deliveryTerms || '').trim()) parts.push(NOTE_PREFIX.deliveryTerms + f.deliveryTerms.trim())
  if ((f.deliveryDate || '').trim()) parts.push(NOTE_PREFIX.deliveryDate + f.deliveryDate.trim())
  if ((f.buyerAddress || '').trim()) parts.push(NOTE_PREFIX.buyerAddress + f.buyerAddress.trim())
  if ((f.buyerAttn || '').trim()) parts.push(NOTE_PREFIX.buyerAttn + f.buyerAttn.trim())
  if ((f.buyerTel || '').trim()) parts.push(NOTE_PREFIX.buyerTel + f.buyerTel.trim())
  if ((f.buyerEmail || '').trim()) parts.push(NOTE_PREFIX.buyerEmail + f.buyerEmail.trim())
  const free = (f.notes || '').trim()
  if (free) parts.push(free)
  return parts.join('\n')
}

export function formFromSavedPi(pi: SavedPiDetail | null, expectedId: string): PiForm {
  if (!pi || pi.id !== expectedId || pi.salesType !== 'EXTERNAL' || !pi.customerId ||
      pi.customer?.id !== pi.customerId || pi.customer.salesType !== 'EXTERNAL') {
    throw new Error('无法读取该 PI，请刷新列表后重试')
  }
  return {
    piCode: pi.piNo || '', customerId: pi.customerId, customerName: pi.customer.companyName || '',
    quotationId: pi.quoteRef || '', piDate: (pi.issuedAt || '').slice(0, 10), validityDays: 30,
    status: pi.status || '', currency: pi.currency || '', totalAmount: pi.amount ?? NaN,
    items: Array.isArray(pi.items) ? pi.items : [], signedAt: '', ...parseNotes(pi.notes),
  }
}

export function buildPiPrintData(form: PiForm): Record<string, any> {
  const bank = getBankAccountForExport(form.currency)
  if (!bank || bank.accountType === 'DOMESTIC' || missingBankFields(bank).length) {
    throw new Error('该币种的外销收款账户不完整，不能打印 PI')
  }
  const activeCurrency = getCurrencyById(form.currency)
  const rows = form.items
  if (!form.piCode || !form.customerName.trim() || !form.currency.trim() || !form.piDate ||
      !rows.length || rows.some(item => !item?.name?.trim() || !Number.isFinite(item.qty) || item.qty <= 0 ||
        !Number.isFinite(item.price) || item.price < 0 || !Number.isFinite(item.amount) ||
        Number((item.qty * item.price).toFixed(2)) !== item.amount) ||
      Number(rows.reduce((sum, item) => sum + item.amount, 0).toFixed(2)) !== form.totalAmount) {
    throw new Error('PI 抬头、日期、币种或商品金额不完整或不一致，不能打印')
  }
  const currencySymbol = activeCurrency?.symbol || form.currency
  const printableItems = rows
    .map((it, idx) => ({
      // 产品编号：销售填了型号/料号就显示它，没填则退化为行号 1、2、3（Item No.）
      productCode: (it.productCode || '').trim() || String(idx + 1),
      hsCode: it.hsCode || '',
      name: it.name || '',
      qty: it.unit ? `${it.qty} ${it.unit}` : String(it.qty),
      price: money(it.price),
      amount: money(it.amount),
    }))
  return {
    // 买方抬头取自本单据可编辑字段（选客户时初始化、之后可自由改、随 PI 保存）。
    // 不再直接从客户对象取：客户资料可能没维护联系人，且列表接口未必带 contacts。
    buyerName: form.customerName,
    buyerAddress: form.buyerAddress,
    buyerAttn: form.buyerAttn,
    buyerTel: form.buyerTel,
    buyerEmail: form.buyerEmail,
    invoiceNo: form.piCode || '',
    invoiceDate: form.piDate || '',
    countryOfOrigin: 'CHINA',
    // 列头占位符 {currencySymbol} 用这个符号注入；PI 打印件不再单独输出 US Dollar 名称行
    currencySymbol,
    currencyName: `${currencySymbol} ${activeCurrency?.nameEn || form.currency}`.trim(),
    items: printableItems,
    totalAmount: `${currencySymbol}${money(form.totalAmount)}`,
    amountInWords: '',
    transactionMethod: form.deliveryTerms || '',
    paymentTerm: form.paymentTerms || '',
    deliveryDate: form.deliveryDate || '',
    remarks: form.notes || '',
    ...buildBankPrintData(form.currency),
  }
}
