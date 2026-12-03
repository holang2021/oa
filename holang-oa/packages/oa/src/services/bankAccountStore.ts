// ============================================================
// 收款账户与回款路径（按币种协同）+ 公司联系资料
// 刘总 2026-11-08：选欧元给欧元账户、选美元给美元账户、选人民币给人民币账户，默认自动协同带出。
// 刘总 2026-11-09（关键口径）：**PI 是外销单据，选 CNY 应带出「人民币外币账户」而不是普通国内账户，
//   回款路径等都按外币账户口径**。故账户性质分三类：
//     FOREIGN     外币账户（USD / EUR）· 出口收汇 · 英文口径
//     CNY_FOREIGN 人民币外币账户（CNY） · 出口收汇 · 英文口径（PI 选人民币时用它）
//     DOMESTIC    人民币账户（CNY） · 内销回款 · 中文开票资料口径（仅资金账户页 / 内销用）
//   两个 CNY 账户共用盖章资料里的真实人民币账号 512912307410901，差别在口径而非账号，绝不编造账号。
//
// 真源与证据（LOCKED 总纲「证据优先级」，绝不编造账号 / 联系方式）：
//  USD ← "PI for Allum Corporation.xls" / "CI for Allum Corporation.xls" 的 Bank details 区 R29-R34
//  CNY ← "126_昊朗（苏州）能源科技有限公司_报价单(1).xlsx" A3/C3/A6/C6/K6/M6（供应商=我方）
//  EUR ← 盖章《开票资料》5129 1230 7435 101 (EUR)
//  公司中英文地址 / 电话 ← 盖章《开票资料》；对外邮箱 ← 真实 Allum PI/CI 单据页头。
//  **打印件页头本来就有公司名 / 地址 / 电话 / 邮箱，银行块不重复添加。**
//
// 存储：复用已有后端 /field-configs 的「每模块整存 JSON」机制
//       （module = bank_accounts / company_profile），不新建表 / 不新建 API / 不加 Prisma 字段（走法B）。
// ============================================================

import api from './api'

export type AccountType = 'FOREIGN' | 'DOMESTIC' | 'CNY_FOREIGN'

export interface BankAccount {
  id: string               // 唯一键：允许同币种多套账户、可单独删除
  currency: string         // 币种代码：USD / EUR / CNY
  accountType: AccountType // 外币账户 / 人民币账户（内销）/ 人民币外币账户
  accountNo: string        // 银行账号
  beneficiaryBank: string  // 开户行（英文，外币 / 出口单据打印用）
  beneficiaryBankCn: string // 开户行（中文，国内账户用）
  bankAddress: string      // 银行地址（英文，出口单据打印用）
  swiftCode: string        // SWIFT（外币 / 人民币外币账户）
  bankCode: string         // 银行行号（国内账户）
  beneficiary: string      // 收款人（英文，出口单据打印用）
  beneficiaryCn: string    // 收款单位（中文，国内账户用）
  taxNo: string            // 统一社会信用代码（国内账户开票资料要素）
  companyAddress: string   // 注册地址（中文）
  paymentRoute: string     // 回款路径补充（中间行 / 汇款附言，自由文本，可空）
  isDefault: boolean       // 该币种默认账户
  updatedAt?: string
}

/** 公司联系资料：一次维护，外币 / 人民币账户共用（外币用英文地址与标签，内销用中文） */
export interface CompanyProfile {
  addressCn: string
  addressEn: string
  tel: string
  email: string
}

export const BANK_ACCOUNT_MODULE = 'bank_accounts'
export const COMPANY_PROFILE_MODULE = 'company_profile'
const STORAGE_KEY = 'holang_bank_accounts_v1'
const PROFILE_STORAGE_KEY = 'holang_company_profile_v1'

// 盖章《开票资料》（刘总 2026-11-08 提供）= 最高优先证据，三个币种账号全齐。
const COMMON_BANK = {
  beneficiaryBank: 'CHINA MERCHANTS BANK SUZHOU BRANCH SUZHOU CHINA',
  beneficiaryBankCn: '招商银行苏州分行营业部',
  bankAddress: 'NO.36 WAN SHENG ROAD SUZHOU INDUSTRIAL PARK SUZHOU JIANGSU CHINA',
  swiftCode: 'CMBCCNBS275',
  bankCode: '3083 0500 8189',
  beneficiary: 'Holang Tech (Suzhou) Co., Ltd',
  beneficiaryCn: '昊朗（苏州）能源科技有限公司',
  taxNo: '91320594MA1NYLU54L',
  companyAddress: '苏州市吴中区金丝港路51号',
}

/** 盖章《开票资料》原件真值 + 真实 PI/CI 单据页头的对外邮箱 */
export const DEFAULT_COMPANY_PROFILE: CompanyProfile = {
  addressCn: '苏州市吴中区金丝港路 51 号',
  addressEn: 'No. 51 Jinsigang Road, Wuzhong District, Suzhou Jiangsu, China',
  tel: '+86 400 0512 711',
  email: 'marketing@holangchina.com',
}

/** 账户性质标签 */
export const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  FOREIGN: '外币账户 · 出口收汇',
  CNY_FOREIGN: '人民币外币账户 · 出口收汇',
  DOMESTIC: '人民币账户 · 内销回款',
}

/**
 * 四套默认账户。两个 CNY 账户是同一真实账号的两种业务口径：
 *  - CNY_FOREIGN 给外销 PI 用（英文 Bank details / SWIFT / 回款路径），isDefault=true
 *  - DOMESTIC 给内销回款用（中文开票资料），isDefault=false
 */
export const DEFAULT_BANK_ACCOUNTS: BankAccount[] = [
  { id: 'bank-usd', ...COMMON_BANK, currency: 'USD', accountNo: '512912307432201', accountType: 'FOREIGN', paymentRoute: '', isDefault: true },
  { id: 'bank-eur', ...COMMON_BANK, currency: 'EUR', accountNo: '512912307435101', accountType: 'FOREIGN', paymentRoute: '', isDefault: true },
  { id: 'bank-cny-foreign', ...COMMON_BANK, currency: 'CNY', accountNo: '512912307410901', accountType: 'CNY_FOREIGN', paymentRoute: '', isDefault: true },
  { id: 'bank-cny', ...COMMON_BANK, currency: 'CNY', accountNo: '512912307410901', accountType: 'DOMESTIC', paymentRoute: '', isDefault: false },
]

/** 打印件银行块的动态标签键：PI/CI 模板 field 用 labelKey 指向这里 */
export const BANK_LABEL_KEYS = {
  title: 'bankDetailsTitle',
  lines: ['bankLabel1', 'bankLabel2', 'bankLabel3', 'bankLabel4', 'bankLabel5', 'bankLabel6'],
} as const

const BLANK_ACCOUNT: Omit<BankAccount, 'id' | 'currency'> = {
  accountType: 'FOREIGN', accountNo: '', beneficiaryBank: '', beneficiaryBankCn: '',
  bankAddress: '', swiftCode: '', bankCode: '', beneficiary: '', beneficiaryCn: '',
  taxNo: '', companyAddress: '', paymentRoute: '', isDefault: false,
}

export function makeBankAccountId(currency: string): string {
  const code = String(currency || 'CUR').toUpperCase()
  return `${code}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

/** 兼容历史数据：老配置没有 id / 新账户性质时补齐，绝不丢已有账号 */
export function normalizeBankAccount(s: any, index = 0): BankAccount {
  const currency = String(s?.currency || 'CNY').toUpperCase()
  const valid: AccountType[] = ['FOREIGN', 'DOMESTIC', 'CNY_FOREIGN']
  const accountType: AccountType = valid.includes(s?.accountType) ? s.accountType : 'FOREIGN'
  return {
    ...BLANK_ACCOUNT,
    ...(s || {}),
    id: String(s?.id || `${currency.toLowerCase()}-${index + 1}`),
    currency,
    accountType,
    isDefault: Boolean(s?.isDefault),
  }
}

let cache: BankAccount[] | null = null
let profileCache: CompanyProfile | null = null

function readLocal(): BankAccount[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) { const p = JSON.parse(raw); if (Array.isArray(p)) return p.map(normalizeBankAccount) }
  } catch { /* ignore */ }
  return null
}
function writeLocal(list: BankAccount[]) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)) } catch { /* ignore */ }
}
function writeLocalProfile(p: CompanyProfile) {
  try { localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(p)) } catch { /* ignore */ }
}

export function getCompanyProfile(): CompanyProfile {
  if (profileCache) return profileCache
  let p: CompanyProfile = { ...DEFAULT_COMPANY_PROFILE }
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY)
    if (raw) p = { ...DEFAULT_COMPANY_PROFILE, ...JSON.parse(raw) }
  } catch { /* ignore */ }
  profileCache = p
  return p
}

export function setCompanyProfile(p: CompanyProfile) {
  profileCache = { ...DEFAULT_COMPANY_PROFILE, ...p }
  writeLocalProfile(profileCache)
}

/** 公司联系资料固定三行（空值不删行，由渲染 / 复制处决定省略） */
export function companyContactLines(isDomestic: boolean): { label: string; value: string }[] {
  const p = getCompanyProfile()
  const l = isDomestic
    ? { address: '公司地址', tel: '电话', email: '邮箱' }
    : { address: 'Company Address', tel: 'Tel', email: 'Email' }
  return [
    { label: l.address, value: isDomestic ? p.addressCn : p.addressEn },
    { label: l.tel, value: p.tel },
    { label: l.email, value: p.email },
  ]
}

function normalizeList(stored: any[]): BankAccount[] {
  return stored.map(normalizeBankAccount)
}

export async function initBankAccounts(requireConfigured = false): Promise<BankAccount[]> {
  try {
    const res = await api.get<Record<string, any[]>>('/field-configs')
    if (res.code === 0 && res.data) {
      const stored = res.data[BANK_ACCOUNT_MODULE]
      if (requireConfigured && !Array.isArray(stored)) throw new Error('缺少收款账户配置')
      cache = Array.isArray(stored) ? normalizeList(stored) : DEFAULT_BANK_ACCOUNTS.map(a => ({ ...a }))
      writeLocal(cache)
      const storedProfile = res.data[COMPANY_PROFILE_MODULE]
      const profile: CompanyProfile = Array.isArray(storedProfile) && storedProfile[0]
        ? { ...DEFAULT_COMPANY_PROFILE, ...storedProfile[0] }
        : { ...DEFAULT_COMPANY_PROFILE }
      profileCache = profile
      writeLocalProfile(profile)
      return cache
    }
  } catch { /* 后端不可用时用本机缓存或内置真源 */ }
  if (requireConfigured) throw new Error('未能读取收款账户配置，不能打印 PI')
  cache = readLocal() || DEFAULT_BANK_ACCOUNTS.map(a => ({ ...a }))
  getCompanyProfile()
  return cache
}

export function getBankAccounts(): BankAccount[] {
  if (cache) return cache
  cache = readLocal() || DEFAULT_BANK_ACCOUNTS.map(a => ({ ...a }))
  return cache
}

/** 币种 → 默认账户（资金账户页 / 内销复制用，不区分单据场景） */
export function getBankAccountForCurrency(currency: string): BankAccount | undefined {
  const code = String(currency || '').toUpperCase()
  const list = getBankAccounts().filter((a) => a.currency === code)
  if (!list.length) return undefined
  return list.find((a) => a.isDefault) || list[0]
}

/**
 * 出口单据（PI / CI）→ 默认账户真源（刘总 11-09）：
 * CNY 必须优先「人民币外币账户」，绝不掉到国内中文账户；其余币种取外币账户。
 */
export function getBankAccountForExport(currency: string): BankAccount | undefined {
  const code = String(currency || '').toUpperCase()
  const list = getBankAccounts().filter((a) => a.currency === code)
  if (!list.length) return undefined
  const preferred: AccountType[] = code === 'CNY'
    ? ['CNY_FOREIGN', 'FOREIGN', 'DOMESTIC']
    : ['FOREIGN', 'CNY_FOREIGN', 'DOMESTIC']
  for (const t of preferred) {
    const hit = list.find(a => a.accountType === t && a.isDefault) || list.find(a => a.accountType === t)
    if (hit) return hit
  }
  return list.find(a => a.isDefault) || list[0]
}

export function withDefaultAccount(list: BankAccount[], id: string): BankAccount[] {
  const target = list.find(a => a.id === id)
  if (!target) return list
  return list.map(a => a.currency === target.currency ? { ...a, isDefault: a.id === id } : a)
}

export async function saveBankAccounts(list: BankAccount[], profile?: CompanyProfile): Promise<void> {
  const now = new Date().toISOString()
  const payload = list.map((a) => ({
    ...normalizeBankAccount(a),
    currency: String(a.currency || '').toUpperCase(),
    updatedAt: now,
  }))
  const res = await api.put<{ code: number; message?: string }>(`/field-configs/${BANK_ACCOUNT_MODULE}`, { fields: payload })
  if (res.code !== 0) throw new Error(res.message || '保存失败')
  cache = payload
  writeLocal(payload)
  if (profile) {
    profileCache = { ...DEFAULT_COMPANY_PROFILE, ...profile }
    writeLocalProfile(profileCache)
  }
  const pRes = await api.put<{ code: number; message?: string }>(
    `/field-configs/${COMPANY_PROFILE_MODULE}`, { fields: [getCompanyProfile()] },
  )
  if (pRes.code !== 0) throw new Error(pRes.message || '公司联系资料保存失败')
}

/**
 * 缺哪些关键资料：国内账户要中文开户行 / 收款主体 / 银行行号；
 * 外币账户与人民币外币账户都要英文开户行 / 收款人 / SWIFT。
 */
export function missingBankFields(a: BankAccount | undefined): string[] {
  if (!a) return ['该币种收款账户']
  const miss: string[] = []
  if (a.accountType === 'DOMESTIC') {
    if (!(a.accountNo || '').trim()) miss.push('银行账号')
    if (!(a.beneficiaryBankCn || '').trim()) miss.push('开户行')
    if (!(a.beneficiaryCn || '').trim()) miss.push('收款单位')
    if (!(a.bankCode || '').trim()) miss.push('银行行号')
  } else {
    if (!(a.accountNo || '').trim()) miss.push('Account No.')
    if (!(a.beneficiaryBank || '').trim()) miss.push('Beneficiary Bank')
    if (!(a.beneficiary || '').trim()) miss.push('Beneficiary')
    if (!(a.swiftCode || '').trim()) miss.push('Swift Code')
  }
  return miss
}

export function isBankAccountComplete(a: BankAccount | undefined): boolean {
  return missingBankFields(a).length === 0
}

/**
 * 生成出口单据（PI / CI）的银行字段：**一律英文外币口径**（含 CNY 走人民币外币账户）。
 * 回款路径为空时给空串，模板 optional 行整行不渲染（刘总 11-09：空白请删除掉）。
 * 账户未维护完整时醒目提示，绝不借用其他币种账号。
 */
export function buildBankPrintData(currency: string): Record<string, string> {
  const code = String(currency || '').toUpperCase()
  const a = getBankAccountForExport(code)
  const labels = {
    title: 'Bank details:',
    lines: ['Beneficiary Bank', 'Bank Address', 'Swift Code', 'Beneficiary', 'Account No.', 'PAYMENT ROUTE'],
  }
  const base: Record<string, string> = { [BANK_LABEL_KEYS.title]: labels.title }
  BANK_LABEL_KEYS.lines.forEach((k, i) => { base[k] = labels.lines[i] })

  // 公司联系资料随打印数据返回（内置模板页头已有，银行块不重复渲染）
  const [cAddr, cTel, cMail] = companyContactLines(false)
  const contact: Record<string, string> = {
    lblCompanyAddress: cAddr.label, companyAddress: cAddr.value,
    lblCompanyTel: cTel.label, companyTel: cTel.value,
    lblCompanyEmail: cMail.label, companyEmail: cMail.value,
  }

  const miss = missingBankFields(a)
  if (!a || miss.length) {
    const hint = `【${code} 收款账户未维护完整：缺 ${miss.join('、')}；请到「ERP·财务 → 资金账户」补充后再发客户】`
    return {
      ...base, ...contact,
      beneficiaryBank: hint, bankAddress: '—', swiftCode: '—', beneficiary: '—',
      beneficiaryAccount: '—', paymentRoute: '',
    }
  }
  return {
    ...base, ...contact,
    beneficiaryBank: a.beneficiaryBank,
    bankAddress: a.bankAddress || '—',
    swiftCode: a.swiftCode || '—',
    beneficiary: a.beneficiary,
    beneficiaryAccount: a.accountNo,
    paymentRoute: a.paymentRoute || '',   // 空值 → 模板整行跳过，不印「—」
  }
}

/**
 * 一键复制给客户的收款信息：按账户自身性质决定语言。
 * 人民币外币账户 / 外币账户 → 英文；国内账户 → 中文。回款路径空则整行省略。
 */
export function buildBankCopyText(a: BankAccount | undefined): string {
  if (!a) return ''
  const isDomestic = a.accountType === 'DOMESTIC'
  const routeLine = (label: string) => (a.paymentRoute || '').trim() ? [`${label}${a.paymentRoute.trim()}`] : []
  const contactLines = companyContactLines(isDomestic)
    .filter(x => String(x.value || '').trim())
    .map(x => `${x.label}${isDomestic ? '：' : ': '}${x.value.trim()}`)
  const tail = contactLines.length ? ['', ...contactLines] : []

  if (isDomestic) {
    return [
      '收款账户信息',
      `开户行：${a.beneficiaryBankCn || a.beneficiaryBank}`,
      `银行行号：${a.bankCode || '—'}`,
      `统一社会信用代码：${a.taxNo || '—'}`,
      `收款单位：${a.beneficiaryCn || a.beneficiary}`,
      `注册地址：${a.companyAddress || '—'}`,
      `银行账号：${a.accountNo}`,
      ...routeLine('回款路径：'),
      ...tail,
    ].join('\n')
  }
  return [
    'Bank details:',
    `Beneficiary Bank: ${a.beneficiaryBank}`,
    `Bank Address: ${a.bankAddress || '—'}`,
    `Swift Code: ${a.swiftCode || '—'}`,
    `Beneficiary: ${a.beneficiary}`,
    `Account No.: ${a.accountNo}`,
    ...routeLine('PAYMENT ROUTE: '),
    ...tail,
  ].join('\n')
}

/** 按币种取默认协同账户的可复制文本（资金账户页用） */
export function buildBankCopyTextForCurrency(currency: string): string {
  const a = getBankAccountForCurrency(currency)
  if (!a || missingBankFields(a).length) return ''
  return buildBankCopyText(a)
}
