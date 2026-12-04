import { useState, useEffect } from 'react'
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Save, Loader2 } from 'lucide-react'
import { createOrder, updateOrder, getOrderById, type Order } from '../services/orderService'
import { getCustomerById, getCustomers } from '../services/customerService'
import { getQuotes } from '../services/quoteService'
import { getDomesticOrderContracts, type Contract } from '../services/contractService'
import { getConfirmedOrderPis, type ProformaInvoice } from '../services/piService'
import { getOpportunityById, type Opportunity } from '../services/opportunityService'
import { useI18n } from '../i18n/I18nContext'
import api from '../services/api'
import { getCurrentUser } from '../services/authService'

// 新建订单默认「销售负责人 = 当前填表人」，仍可在输入框自由修改。
// 仅作为新建表单初始值；编辑老单由 setForm(服务端订单) 整单覆盖，绝不回填覆盖历史真事实。
const emptyForm = (): Order => ({
  id: '',
  customerId: '',
  quotationId: '',
  code: '',
  amount: 0,
  amountWithoutTax: 0,
  status: 'pending',
  salesPerson: getCurrentUser()?.name?.trim() || '',
  createdAt: '',
  orderDate: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()),
  deliveryDate: '',
  businessLine: '',
  approvalStatus: 'pending',
  flowStatus: 'running',
  expectedDeliveryDate: '',
  contractEntity: '',
  salesMode: '直销',
  salesType: '',
  endUser: '',
  productType: '标准品',
  paymentMethod: '银行转账',
  receiver: '',
  receiverPhone: '',
  receiverAddress: '',
  contractFile: '',
  techAgreement: '',
  specialReq: '',
  collectedAmount: 0,
  invoicedAmount: 0,
  taxRate: 13,
  discount: 0,
  items: [],
})

const statusOptions = ['pending', 'confirmed', 'in_production', 'shipped', 'delivered', 'cancelled']
const statusLabels: Record<string, string> = {
  pending: '待确认', confirmed: '已确认', in_production: '生产中',
  shipped: '已发货', delivered: '已交付', cancelled: '已取消',
}
const salesModeOptions = ['直销', '渠道', '代理']
const productTypeOptions = ['标准品', '定制']
const paymentMethodOptions = ['银行转账', '承兑', '现金']

export default function OrderForm() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { t } = useI18n()
  const isEdit = !!id
  const isExportRoute = location.pathname.startsWith('/export')
  const basePath = isExportRoute ? '/export' : '/domestic'
  const prefilledCustomerId = searchParams.get('customerId') || ''
  const prefilledOpportunityId = searchParams.get('opportunityId') || ''
  const isManualNewOrder = !isEdit && !prefilledOpportunityId
  const returnTo = searchParams.get('returnTo') || ''
  const safeReturnTo = returnTo.startsWith(`${basePath}/`) ? returnTo : `${basePath}/orders`

  const [form, setForm] = useState<Order>(emptyForm)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [customerList, setCustomerList] = useState<{id:string;name:string;code:string}[]>([])
  const [quoteList, setQuoteList] = useState<{id:string;code:string;customerId:string;amount:number}[]>([])
  const [sourceOpportunity, setSourceOpportunity] = useState<Opportunity | null>(null)
  const needsContract = !isEdit && !isExportRoute
  const needsPi = !isEdit && isExportRoute
  const lockSourceCustomer = needsContract && !!prefilledOpportunityId
  const sourceCustomerId = sourceOpportunity?.id === prefilledOpportunityId
    ? sourceOpportunity.customerId || sourceOpportunity.customer?.id : undefined
  const sourceCustomerReady = !lockSourceCustomer || (!!sourceCustomerId && sourceCustomerId === form.customerId)
  const [contractId, setContractId] = useState('')
  const [contractResult, setContractResult] = useState<{ customerId: string; list: Contract[]; error?: string } | null>(null)
  const [contractRetry, setContractRetry] = useState(0)
  const currentContracts = contractResult?.customerId === form.customerId ? contractResult : null
  const selectedContract = needsContract ? currentContracts?.list.find(contract => contract.id === contractId) : undefined
  const differentContractAmount = selectedContract && selectedContract.amount > 0 && form.amount > 0 &&
    Math.round(selectedContract.amount * 100) !== Math.round(form.amount * 100)
  const [piId, setPiId] = useState('')
  const [piResult, setPiResult] = useState<{ customerId: string; list: ProformaInvoice[]; error?: string } | null>(null)
  // 「销售负责人」名单：从系统用户拉选，不允许手写。null = 未加载或无权限（销售角色降级为仅自己）。
  const [salesOptions, setSalesOptions] = useState<{ name: string; role: string }[] | null>(null)
  const [piRetry, setPiRetry] = useState(0)
  const currentPis = piResult?.customerId === form.customerId ? piResult : null
  const selectedPi = currentPis?.list.find(invoice => invoice.id === piId)
  const currency = selectedPi?.currency
  const selectedPiCurrency = currency && /^[A-Z]{3}$/.test(currency) && currency !== 'XXX' && currency !== 'XTS' ? currency : null

  const resetPiPrice = (nextPiId: string) => {
    setPiId(nextPiId)
    setForm(prev => ({ ...prev, amount: 0, amountWithoutTax: 0 }))
  }

  useEffect(() => {
    // 拉用户名单供「销售负责人」下拉（管理员/经理可帮销售同事选择）；
    // 销售角色无 GET /users 权限时静默降级为仅当前填表人一项，后端零改动。
    api.get('/users').then(res => {
      const users: { name: string; role: string; isActive?: boolean }[] = Array.isArray(res?.data) ? res.data : []
      const rank: Record<string, number> = { EXTERNAL_SALES: 0, INTERNAL_SALES: 0, EXTERNAL_LEAD: 1, INTERNAL_LEAD: 1, SALES_MANAGER: 1, MANAGER: 1, ADMIN: 2 }
      const active = users.filter(u => u.isActive !== false && u.name?.trim())
      active.sort((a, b) => (rank[a.role] ?? 9) - (rank[b.role] ?? 9) || a.name.localeCompare(b.name, 'zh'))
      setSalesOptions(active.map(u => ({ name: u.name, role: u.role })))
    }).catch(() => setSalesOptions(null))
  }, [])

  useEffect(() => {
    let active = true
    const customerId = form.customerId
    if (needsPi) resetPiPrice('')
    setPiResult(null)
    if (needsPi && customerId) {
      getConfirmedOrderPis(customerId).then(list => {
        if (active) setPiResult({ customerId, list })
      }).catch(() => {
        if (active) setPiResult({ customerId, list: [], error: 'PI 加载失败' })
      })
    }
    return () => { active = false }
  }, [needsPi, form.customerId, piRetry])

  useEffect(() => {
    let active = true
    const customerId = form.customerId
    setContractId('')
    setContractResult(null)
    if (needsContract && customerId) {
      getDomesticOrderContracts(customerId).then(list => {
        if (active) setContractResult({ customerId, list })
      }).catch(() => {
        if (active) setContractResult({ customerId, list: [], error: '合同加载失败' })
      })
    }
    return () => { active = false }
  }, [needsContract, form.customerId, contractRetry])

  useEffect(() => {
    getCustomers({ pageSize: 500 }).then(async res => {
      const customers = res.list.map(c => ({ id: c.id, name: c.name, code: c.code }))
      if (prefilledCustomerId && !customers.some(c => c.id === prefilledCustomerId)) {
        try {
          const customer = await getCustomerById(prefilledCustomerId)
          if (customer) customers.unshift({ id: customer.id, name: customer.name, code: customer.code })
        } catch {
          // 上下文客户已不可访问时，保留正常客户列表供用户重新选择。
        }
      }
      setCustomerList(customers)
    }).catch(() => {})
    getQuotes({ pageSize: 500 }).then(res => {
      setQuoteList(res.list.map(q => ({ id: q.id, code: q.code, customerId: q.customerId, amount: q.amount })))
    }).catch(() => {})
  }, [prefilledCustomerId])

  useEffect(() => {
    let active = true
    setSourceOpportunity(null)
    if (isEdit && id) {
      setLoading(true)
      getOrderById(id).then(o => {
        if (!active) return
        if (o) setForm(o as Order)
        setLoading(false)
      }).catch(() => { if (active) setLoading(false) })
    } else if (prefilledOpportunityId) {
      setLoading(false)
      getOpportunityById(prefilledOpportunityId).then(opp => {
        if (!active) return
        setSourceOpportunity(opp)
        if (!opp) {
          setForm(prev => ({ ...prev, code: '', customerId: lockSourceCustomer ? '' : prefilledCustomerId || prev.customerId }))
          return
        }
        const amount = isExportRoute ? 0 : opp.expectedAmount || 0
        setForm(prev => ({
          ...prev,
          code: '',
          customerId: lockSourceCustomer ? opp.customerId || opp.customer?.id || '' : opp.customerId || prefilledCustomerId || prev.customerId,
          amount: isExportRoute ? amount : Math.round(amount * (100 + (prev.taxRate ?? 0))) / 100,
          amountWithoutTax: amount,
          specialReq: opp.description ? `来自商机：${opp.name}\n${opp.description}` : prev.specialReq,
        }))
      }).catch(() => {
        if (active) setForm(prev => ({ ...prev, code: '', customerId: lockSourceCustomer ? '' : prefilledCustomerId || prev.customerId }))
      })
    } else {
      setLoading(false)
      // 新建订单不预填单号：留空由后端统一编码(OR+year+6位)，避免前端假号同日重号
      setForm(prev => ({ ...prev, code: '', customerId: prefilledCustomerId || prev.customerId }))
    }
    return () => { active = false }
  }, [id, isEdit, isExportRoute, lockSourceCustomer, prefilledCustomerId, prefilledOpportunityId])

  const update = (field: keyof Order, value: any) => {
    setForm(prev => ({ ...prev, [field]: value }))
  }

  const goBack = () => {
    navigate(safeReturnTo)
  }

  const handleSave = async () => {
    if (!sourceCustomerReady) { alert('无法核实来源商机的客户，请返回商机重试'); return }
    if (!form.customerId) { alert('请选择客户'); return }
    if (!isEdit && !form.orderDate) { alert('请选择下单日期'); return }
    if (needsPi && !selectedPi) { alert('请选择该客户已确认的外销 PI'); return }
    if (needsPi && !selectedPiCurrency) { alert('所选 PI 的原币待核，请先核对币种'); return }
    if (!form.amount || form.amount <= 0) { alert('请输入订单金额'); return }
    if (needsContract && !selectedContract) {
      alert('请选择该客户已确认的内销合同')
      return
    }
    setSaving(true)
    try {
      const payload: any = {
        customerId: form.customerId,
        ...(needsContract ? { contractId } : {}),
        ...(needsPi ? { piId } : {}),
        orderCode: form.code,
        amount: isExportRoute ? form.amountWithoutTax ?? form.amount : form.amount,
        amountWithoutTax: form.amountWithoutTax ?? undefined,
        status: form.status,
        salesPerson: form.salesPerson,
        businessLine: form.businessLine,
        orderDate: form.orderDate || null,
        deliveryDate: form.deliveryDate || null,
        expectedDeliveryDate: form.expectedDeliveryDate || null,
        contractEntity: form.contractEntity,
        salesMode: form.salesMode,
        endUser: form.endUser,
        productType: form.productType,
        paymentMethod: form.paymentMethod,
        receiver: form.receiver,
        receiverPhone: form.receiverPhone,
        receiverAddress: form.receiverAddress,
        specialReq: form.specialReq,
        opportunityId: prefilledOpportunityId || undefined,
        discount: form.discount,
        taxRate: isExportRoute ? (isEdit && form.amountWithoutTax == null ? undefined : 0) : form.taxRate ?? undefined,
      }
      if (isEdit && id) {
        await updateOrder(id, payload)
      } else {
        const result = await createOrder(payload)
        if (result && result.code !== 0) {
          throw new Error(result.message || '服务器未接受建单请求')
        }
        if (typeof result?.data?.id !== 'string' || !result.data.id.trim()) {
          alert('未收到有效的订单 ID，无法确认是否已建单。请先核对订单列表，避免重复提交。')
          return
        }
      }
      navigate(safeReturnTo)
    } catch (err: any) {
      alert('保存失败: ' + (err?.message || '未知错误'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400">
          <ArrowLeft size={18} />
        </button>
        <h1 className="text-xl font-bold text-gray-900">{isEdit ? '编辑订单' : '新建订单'}</h1>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">基本信息</h3>
        {sourceOpportunity && (
          <div className="rounded-lg border border-green-100 bg-green-50 px-3 py-2 text-sm text-green-800">
            <div className="font-medium">由商机转订单：{sourceOpportunity.name}</div>
            <div className="mt-1 text-xs leading-5 text-green-700">
              {isExportRoute ? '商机预测额不计入订单。请选已确认的 PI，按其原币填写本次订单未税金额。' : '预测金额按未税预填，仅供核对；订单金额、税率、优惠和交付信息以最终合同为准。'}
              {sourceOpportunity.productIntents?.length ? ` 意向产品：${sourceOpportunity.productIntents.map(item => item.product ? `${item.product.name}${item.product.model ? ` (${item.product.model})` : ''}` : item.productId).join('、')}` : ' 暂无意向产品。'}
            </div>
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">订单编号</label>
            <input type="text" value={form.code || '（保存后自动生成）'} disabled className="input bg-gray-50 text-sm" placeholder="保存后自动生成" />
          </div>
          <div>
            <label htmlFor="order-customer" className="block text-xs font-medium text-gray-500 mb-1">客户 *</label>
            <select
              id="order-customer"
              disabled={lockSourceCustomer}
              value={lockSourceCustomer ? sourceCustomerId || '' : form.customerId}
              onChange={e => update('customerId', e.target.value)}
              className="input text-sm"
            >
              <option value="">{lockSourceCustomer ? '尚未核实来源客户' : '请选择客户'}</option>
              {lockSourceCustomer
                ? sourceCustomerId && <option value={sourceCustomerId}>{sourceOpportunity?.customer?.companyName || customerList.find(customer => customer.id === sourceCustomerId)?.name || sourceCustomerId}</option>
                : customerList.map(c => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
            </select>
            {lockSourceCustomer && <p className="mt-1 text-xs text-gray-500">{sourceCustomerReady ? '客户由来源商机确定，不可更改。' : '核实来源客户后才能保存；若一直未能核实，请返回商机重试。'}</p>}
          </div>
          {needsContract && (
            <div>
              <label htmlFor="order-contract" className="block text-xs font-medium text-gray-500 mb-1">已确认的内销合同 *</label>
              <select id="order-contract" className="input text-sm" value={contractId}
                onChange={event => setContractId(event.target.value)} disabled={!currentContracts?.list.length}>
                <option value="">{!form.customerId ? '请先选择客户' : !currentContracts ? '正在加载合同…' :
                  currentContracts.error || (currentContracts.list.length ? '请选择合同' : '该客户暂无已确认的内销合同')}</option>
                {currentContracts?.list.map(contract => (
                  <option key={contract.id} value={contract.id}>{contract.contractNo || contract.id} · ¥{contract.amount.toLocaleString()}</option>
                ))}
              </select>
              {currentContracts?.error && <button type="button" className="text-sm text-brand-600" onClick={() => setContractRetry(value => value + 1)}>重新加载合同</button>}
              {differentContractAmount && <p role="status" aria-label="内销订单金额核对" className="mt-1 text-xs text-amber-700">
                合同记录金额 ¥{selectedContract.amount.toLocaleString('zh-CN')}，本单含税金额 ¥{form.amount.toLocaleString('zh-CN')}。金额不同，请核对签约单据、计税口径和本次下单金额。
              </p>}
            </div>
          )}
          {needsPi && (
            <div>
              <label htmlFor="order-pi" className="block text-xs font-medium text-gray-500 mb-1">已确认的外销 PI *</label>
              <select id="order-pi" className="input text-sm" value={piId}
                onChange={event => resetPiPrice(event.target.value)} disabled={!currentPis?.list.length}>
                <option value="">{!form.customerId ? '请先选择客户' : !currentPis ? '正在加载 PI…' :
                  currentPis.error || (currentPis.list.length ? '请选择 PI' : '该客户暂无已确认的外销 PI')}</option>
                {currentPis?.list.map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.piNo || invoice.id} · {invoice.currency || '币种待核'}</option>)}
              </select>
              {currentPis?.error && <button type="button" className="text-sm text-brand-600" onClick={() => setPiRetry(value => value + 1)}>重新加载 PI</button>}
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">关联报价</label>
            <select
              value={form.quotationId}
              onChange={e => update('quotationId', e.target.value)}
              className="input text-sm"
            >
              <option value="">请选择报价（可选）</option>
              {quoteList.filter(q => q.customerId === form.customerId).map(q => (
                <option key={q.id} value={q.id}>{isExportRoute ? q.code : `${q.code} - ¥${q.amount.toLocaleString()}`}</option>
              ))}
            </select>
          </div>
          {isExportRoute ? (
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-gray-500 mb-1">合同金额（未税，PI 原币：{(needsPi ? selectedPiCurrency : form.piCurrency) || '待核'}）*</label>
              <input
                type="number"
                disabled={needsPi && !selectedPiCurrency}
                value={form.amountWithoutTax || ''}
                onChange={e => {
                  const v = parseFloat(e.target.value) || 0
                  update('amountWithoutTax', v)
                  update('amount', v)
                }}
                className="input text-sm"
                placeholder="请输入未税合同金额"
              />
              <p className="mt-1 text-[11px] text-amber-500">{needsPi ? '请按所选 PI 的原币填写本次未税金额；更换 PI 后须重新填写。' : '外销合同均为未税价格，不计税、无含税选项'}</p>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">计税方式 *</label>
                <select
                  value={form.taxRate == null ? '' : String(form.taxRate)}
                  onChange={e => {
                    const v = Number(e.target.value)
                    update('taxRate', v)
                    const amt = form.amount || 0
                    update('amountWithoutTax', v === 0 ? amt : Math.round((amt / (1 + v / 100)) * 100) / 100)
                  }}
                  className="input text-sm"
                >
                  {form.taxRate == null && <option value="">税率待核</option>}
                  <option value="13">增值税 13%</option>
                  <option value="6">增值税 6%</option>
                  <option value="0">未税（无税）</option>
                </select>
              </div>
              {form.taxRate === 0 ? (
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-gray-500 mb-1">未税金额（合同总额）*</label>
                  <input
                    type="number"
                    value={form.amount || ''}
                    onChange={e => {
                      const v = parseFloat(e.target.value) || 0
                      update('amount', v)
                      update('amountWithoutTax', v)
                    }}
                    className="input text-sm"
                    placeholder="请输入未税合同金额"
                  />
                  <p className="mt-1 text-xs text-gray-500">含税合同额：¥{form.amount.toLocaleString()}（零税率，与未税金额相同）</p>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1">含税金额（合同总额）*</label>
                    <input
                      type="number"
                      value={form.amount || ''}
                      onChange={e => {
                        const v = parseFloat(e.target.value) || 0
                        update('amount', v)
                        update('amountWithoutTax', form.taxRate == null ? null : Math.round((v / (1 + form.taxRate / 100)) * 100) / 100)
                      }}
                      className="input text-sm"
                      placeholder="请输入含税合同金额"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1">未税金额（自动计算）</label>
                    <input
                      type="number"
                      value={form.amountWithoutTax ?? ''}
                      className="input text-sm bg-gray-50"
                      disabled
                    />
                  </div>
                </>
              )}
            </>
          )}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">订单状态 *</label>
            <select
              value={form.status}
              onChange={e => update('status', e.target.value)}
              className="input text-sm"
            >
              {statusOptions.map(s => <option key={s} value={s}>{statusLabels[s]}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">业务线</label>
            <select
              value={form.businessLine}
              onChange={e => update('businessLine', e.target.value)}
              className="input text-sm"
            >
              <option value="">请选择</option>
              <option value="industrial">工业</option>
              <option value="retail">零售</option>
              <option value="oem">OEM</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">下单日期 *</label>
            <input
              type="date"
              value={form.orderDate?.slice(0, 10) || ''}
              onChange={e => update('orderDate', e.target.value)}
              className="input text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">交付日期 *</label>
            <input
              type="date"
              value={form.deliveryDate}
              onChange={e => update('deliveryDate', e.target.value)}
              className="input text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">期望交付日期</label>
            <input
              type="date"
              value={form.expectedDeliveryDate}
              onChange={e => update('expectedDeliveryDate', e.target.value)}
              className="input text-sm"
            />
          </div>
          <div>
            <label htmlFor="order-sales-person" className="block text-xs font-medium text-gray-500 mb-1">销售负责人</label>
            {(() => {
              // 选项：管理员/经理=全名单（销售在前）；无名单权限=仅当前填表人。
              // 历史兜底：编辑老单时若历史负责人不在名单（如离职同事），保留为只读选项，绝不静默丢历史真事实。
              const me = getCurrentUser()
              const base = salesOptions ?? (me?.name?.trim() ? [{ name: me.name.trim(), role: me.role || '' }] : [])
              const list = form.salesPerson && !base.some(o => o.name === form.salesPerson)
                ? [{ name: form.salesPerson, role: 'HISTORY' }, ...base]
                : base
              return (
                <select
                  id="order-sales-person"
                  aria-describedby={isManualNewOrder ? 'order-sales-person-hint' : undefined}
                  value={form.salesPerson}
                  onChange={e => update('salesPerson', e.target.value)}
                  className="input text-sm"
                >
                  {!form.salesPerson && <option value="">请选择销售负责人</option>}
                  {list.map(o => (
                    <option key={o.name} value={o.name}>
                      {o.role === 'HISTORY' ? `${o.name}（历史记录）` : o.name}
                    </option>
                  ))}
                </select>
              )
            })()}
            {isManualNewOrder && (
              <p id="order-sales-person-hint" className="mt-1 text-xs leading-5 text-gray-600">
                从名单中选择销售部同事，不允许手写；默认为填表人，管理员/经理可代选。订单确认后按确认时的负责人计入业绩。
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">商务信息</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">签约主体</label>
            <input
              type="text"
              value={form.contractEntity}
              onChange={e => update('contractEntity', e.target.value)}
              className="input text-sm"
              placeholder="请输入签约主体"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">销售模式</label>
            <select
              value={form.salesMode}
              onChange={e => update('salesMode', e.target.value)}
              className="input text-sm"
            >
              {salesModeOptions.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">终端用户</label>
            <input
              type="text"
              value={form.endUser}
              onChange={e => update('endUser', e.target.value)}
              className="input text-sm"
              placeholder="请输入终端用户"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">产品类型</label>
            <select
              value={form.productType}
              onChange={e => update('productType', e.target.value)}
              className="input text-sm"
            >
              {productTypeOptions.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">付款方式</label>
            <select
              value={form.paymentMethod}
              onChange={e => update('paymentMethod', e.target.value)}
              className="input text-sm"
            >
              {paymentMethodOptions.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">优惠金额</label>
            <input
              type="number"
              value={form.discount || ''}
              onChange={e => update('discount', parseFloat(e.target.value) || 0)}
              className="input text-sm"
              placeholder="0"
            />
          </div>
        </div>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">收货信息</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">收货人</label>
            <input
              type="text"
              value={form.receiver}
              onChange={e => update('receiver', e.target.value)}
              className="input text-sm"
              placeholder="请输入收货人"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">收货人电话</label>
            <input
              type="text"
              value={form.receiverPhone}
              onChange={e => update('receiverPhone', e.target.value)}
              className="input text-sm"
              placeholder="请输入收货人电话"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-gray-500 mb-1">收货地址</label>
            <textarea
              value={form.receiverAddress}
              onChange={e => update('receiverAddress', e.target.value)}
              className="input text-sm"
              rows={2}
              placeholder="请输入收货地址"
            />
          </div>
        </div>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">财务信息</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">已回款金额</label>
            <input
              type="number"
              value={form.collectedAmount || ''}
              onChange={e => update('collectedAmount', parseFloat(e.target.value) || 0)}
              className="input text-sm"
              placeholder="0"
              disabled
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">已开票金额</label>
            <input
              type="number"
              value={form.invoicedAmount || ''}
              onChange={e => update('invoicedAmount', parseFloat(e.target.value) || 0)}
              className="input text-sm"
              placeholder="0"
              disabled
            />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-3">
        <button onClick={goBack} className="btn-secondary text-sm">取消</button>
        <button
          onClick={handleSave}
          disabled={saving || !sourceCustomerReady}
          className="btn-primary text-sm inline-flex items-center gap-1.5"
        >
          <Save size={15} />
          {saving ? '保存中...' : '保存'}
        </button>
      </div>
    </div>
  )
}
