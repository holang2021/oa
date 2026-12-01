import { useState, useEffect } from 'react'
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Save, AlertTriangle } from 'lucide-react'
import { createPayment, updatePayment, getPaymentById } from '../services/paymentService'
import { getCustomerById, getCustomers } from '../services/customerService'
import { getOrderById, getOrders, type Order } from '../services/orderService'
import { formatPiAmount } from '../services/piMoney'

interface PaymentDraft {
  id: string
  customerId: string
  orderId: string
  code: string
  amount: number
  type: string
  status: string
  plannedDate: string
  receivedDate: string
  paymentMethod: string
  confirmedFinance: string
  confirmedFinanceDate: string
  paymentVoucher: string
  paymentRatio: number
  customerAccount: string
  applyDate: string
  remark: string
}
const emptyForm = (): PaymentDraft => ({
  id: '',
  customerId: '',
  orderId: '',
  code: '',
  amount: 0,
  type: 'advance',
  status: 'pending',
  plannedDate: '',
  receivedDate: '',
  paymentMethod: '银行转账',
  confirmedFinance: 'pending',
  confirmedFinanceDate: '',
  paymentVoucher: '',
  paymentRatio: 0,
  customerAccount: '',
  applyDate: '',
  remark: '',
})

const typeOptions = ['advance', 'shipment', 'arrival', 'commissioning', 'retention', 'final', 'other']
const typeLabels: Record<string, string> = { advance: '预付款', shipment: '发货款', arrival: '到货款', commissioning: '调试款', retention: '质保金', final: '尾款', other: '其他', deposit: '定金', progress: '进度款' }
const paymentMethodOptions = ['银行转账', '承兑', '现金']
const paymentEligibleStatuses = new Set(['CONFIRMED', 'IN_PRODUCTION', 'SHIPPED', 'DELIVERED'])
const canRegisterPayment = (order: Order) => paymentEligibleStatuses.has(order.status.toUpperCase())

export default function PaymentForm() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const isEdit = !!id
  const isExportRoute = location.pathname.startsWith('/export')
  const basePath = isExportRoute ? '/export' : '/domestic'
  const prefilledCustomerId = searchParams.get('customerId') || ''
  const prefilledOrderId = searchParams.get('orderId') || ''
  const returnTo = searchParams.get('returnTo') || ''
  const safeReturnTo = returnTo.startsWith(`${basePath}/`) ? returnTo : `${basePath}/collections`

  const [form, setForm] = useState<PaymentDraft>(emptyForm)
  const [saving, setSaving] = useState(false)
  const [createResultUncertain, setCreateResultUncertain] = useState(false)
  const [loadingOptions, setLoadingOptions] = useState(true)
  const [customerList, setCustomerList] = useState<{ id: string; name: string }[]>([])
  const [orderList, setOrderList] = useState<Order[]>([])

  useEffect(() => {
    setLoadingOptions(true)
    Promise.all([
      getCustomers({ pageSize: 500 }),
      getOrders({ pageSize: 500 }),
    ]).then(async ([customerRes, orderRes]) => {
      const customers = customerRes.list.map(c => ({ id: c.id, name: c.name }))
      if (prefilledCustomerId && !customers.some(c => c.id === prefilledCustomerId)) {
        try {
          const customer = await getCustomerById(prefilledCustomerId)
          if (customer) customers.unshift({ id: customer.id, name: customer.name })
        } catch {
          // 上下文客户已不可访问时，保留正常客户列表供用户重新选择。
        }
      }
      let orders = orderRes.list
      if (prefilledOrderId && !orders.some(o => o.id === prefilledOrderId)) {
        try {
          const order = await getOrderById(prefilledOrderId)
          if (order) {
            orders = [order, ...orders]
            if (order.customerId && !customers.some(c => c.id === order.customerId)) {
              try {
                const customer = await getCustomerById(order.customerId)
                if (customer) customers.unshift({ id: customer.id, name: customer.name })
              } catch {
                // 订单已带客户 ID，客户名称缺失不阻塞发起回款。
              }
            }
          }
        } catch {
          // 订单不可访问时，保留正常订单列表供用户重新选择。
        }
      }
      setCustomerList(customers)
      setOrderList(orders)
    }).catch(() => {}).finally(() => setLoadingOptions(false))
  }, [prefilledCustomerId, prefilledOrderId])

  useEffect(() => {
    if (isEdit && id) {
      getPaymentById(id).then(p => {
        if (p) {
          setForm(prev => ({
            ...prev,
            ...p,
            orderId: p.orderId || '',
            code: p.paymentCode || '',
            type: (p.type || 'DEPOSIT').toLowerCase(),
            status: (p.status || 'PENDING').toLowerCase(),
            paymentVoucher: p.voucher || '',
            confirmedFinance: p.confirmedFinance || 'pending',
            confirmedFinanceDate: p.confirmedFinanceDate || '',
            plannedDate: p.plannedDate || '',
            receivedDate: p.receivedDate || '',
            paymentMethod: p.paymentMethod || '银行转账',
            paymentRatio: p.paymentRatio || 0,
            customerAccount: p.customerAccount || '',
            applyDate: p.applyDate || '',
            remark: p.remark || '',
          }))
        }
      }).catch(() => {})
    } else {
      setForm(prev => ({ ...prev, customerId: prefilledCustomerId || prev.customerId, orderId: prefilledOrderId || prev.orderId, code: '' }))
    }
  }, [id, isEdit, prefilledCustomerId, prefilledOrderId])

  // 当选择订单时，自动带出客户
  useEffect(() => {
    if (form.orderId) {
      const order = orderList.find(o => o.id === form.orderId)
      if (order) {
        setForm(prev => ({ ...prev, customerId: order.customerId }))
      }
    }
  }, [form.orderId, orderList])

  const update = (field: keyof PaymentDraft, value: any) => {
    setForm(prev => ({ ...prev, [field]: value }))
  }

  const goBack = () => {
    navigate(safeReturnTo)
  }

  const handleSave = async () => {
    if (!form.orderId) { alert('请选择订单'); return }
    if (selectedOrderIneligible) { alert('该订单当前状态不能登记回款'); return }
    if (!isEdit && isExportRoute && !selectedOrder?.piCurrency) { alert('无法核实订单 PI 原币，暂不能登记回款'); return }
    if (!form.amount || form.amount <= 0) { alert('请输入回款金额'); return }
    setCreateResultUncertain(false)
    setSaving(true)
    try {
      const payload: any = {
        customerId: form.customerId,
        ...(isExportRoute && selectedOrder?.piCurrency ? { currency: selectedOrder.piCurrency } : {}),
        orderId: form.orderId,
        paymentCode: form.code,
        amount: form.amount,
        type: (form.type || 'PROGRESS').toUpperCase(),
        status: (form.status || 'PENDING').toUpperCase(),
        plannedDate: form.plannedDate || null,
        receivedDate: form.receivedDate || null,
        paymentMethod: form.paymentMethod,
        paymentRatio: form.paymentRatio,
        voucher: form.paymentVoucher,
        confirmedFinance: form.confirmedFinance,
        confirmedFinanceDate: form.confirmedFinanceDate || null,
        applyDate: form.applyDate || null,
        customerAccount: form.customerAccount,
        remark: form.remark,
      }
      if (isEdit && id) {
        const res = await updatePayment(id, payload)
        if (res.code !== 0) throw new Error(res.message || '保存失败')
      } else {
        const res = await createPayment(payload)
        if (res && res.code >= 400 && res.code < 500 && res.code !== 408) {
          alert('保存失败: ' + (res.message || '服务器未接受这笔回款'))
          return
        }
        if (res?.code !== 0 || typeof res.data?.id !== 'string' || !res.data.id.trim()) {
          setCreateResultUncertain(true)
          return
        }
      }
      navigate(safeReturnTo)
    } catch (err: any) {
      if (isEdit) alert('保存失败: ' + (err?.message || '未知错误'))
      else setCreateResultUncertain(true)
    } finally {
      setSaving(false)
    }
  }

  const getCustomerName = (cid: string) => customerList.find(c => c.id === cid)?.name || ''

  const availableOrders = orderList.filter(order =>
    (!form.customerId || order.customerId === form.customerId) && canRegisterPayment(order)
  )
  const selectedOrder = form.orderId ? orderList.find(o => o.id === form.orderId) : undefined
  const visibleOrders = selectedOrder && !availableOrders.some(o => o.id === selectedOrder.id)
    ? [selectedOrder, ...availableOrders]
    : availableOrders
  const selectedOrderIneligible = !isEdit && !!selectedOrder && !canRegisterPayment(selectedOrder)

  const orderCreateParams = new URLSearchParams({
    customerId: form.customerId,
    returnTo: safeReturnTo,
  })

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400">
          <ArrowLeft size={18} />
        </button>
        <h1 className="text-xl font-bold text-gray-900">{isEdit ? '编辑回款' : '新建回款'}</h1>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">关联信息</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">回款编号</label>
            <input type="text" value={form.code} disabled className="input bg-gray-50 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">关联订单 *</label>
            <select
              value={form.orderId}
              onChange={e => update('orderId', e.target.value)}
              className="input text-sm"
            >
              <option value="">请选择订单</option>
              {visibleOrders.map(o => (
                <option key={o.id} value={o.id}>
                  {o.code} - {isExportRoute ? formatPiAmount(o.amount, o.piCurrency) : `¥${o.amount.toLocaleString()}`} ({getCustomerName(o.customerId)})
                </option>
              ))}
            </select>
            {form.customerId && !loadingOptions && visibleOrders.length === 0 && (
              <div className="mt-2 flex items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                <span className="inline-flex items-start gap-1.5"><AlertTriangle size={14} className="mt-0.5 shrink-0" />该客户暂无可登记回款的订单。可选择已确认、生产中、已发货或已交付的订单。</span>
                <button type="button" onClick={() => navigate(`${basePath}/orders/new?${orderCreateParams.toString()}`)} className="shrink-0 font-medium text-brand-600 hover:text-brand-700">新建订单</button>
              </div>
            )}
            {selectedOrderIneligible && (
              <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                该订单当前状态不能登记回款，请选择可回款的订单。
              </div>
            )}
          </div>
          {form.customerId && (
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">关联客户</label>
              <input type="text" value={getCustomerName(form.customerId)} disabled className="input bg-gray-50 text-sm" />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">回款类型 *</label>
            <select
              value={form.type}
              onChange={e => update('type', e.target.value)}
              className="input text-sm"
            >
              {typeOptions.map(t => <option key={t} value={t}>{typeLabels[t]}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">回款信息</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">回款金额{isExportRoute ? `（PI 原币：${selectedOrder?.piCurrency || '待核'}，不折算）` : ''} *</label>
            <input
              type="number"
              value={form.amount || ''}
              onChange={e => update('amount', parseFloat(e.target.value) || 0)}
              className="input text-sm"
              placeholder="请输入回款金额"
            />
            {isExportRoute && <p className="mt-1 text-xs text-gray-500">仅登记与订单 PI 同币种的金额；实际到账币种不同，请勿在此登记。</p>}
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">回款状态 *</label>
            <select
              value={form.status}
              onChange={e => update('status', e.target.value)}
              className="input text-sm"
            >
              <option value="pending">待回款</option>
              <option value="received">已到账</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">计划回款日期 *</label>
            <input
              type="date"
              value={form.plannedDate}
              onChange={e => update('plannedDate', e.target.value)}
              className="input text-sm"
            />
          </div>
          {form.status === 'received' && (
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">实际到账日期</label>
              <input
                type="date"
                value={form.receivedDate}
                onChange={e => update('receivedDate', e.target.value)}
                className="input text-sm"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">回款方式</label>
            <select
              value={form.paymentMethod}
              onChange={e => update('paymentMethod', e.target.value)}
              className="input text-sm"
            >
              {paymentMethodOptions.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">回款比例(%)</label>
            <input
              type="number"
              value={form.paymentRatio || ''}
              onChange={e => update('paymentRatio', parseFloat(e.target.value) || 0)}
              className="input text-sm"
              placeholder="0-100"
              min="0"
              max="100"
            />
          </div>
        </div>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">财务确认</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">财务确认</label>
            <select
              value={form.confirmedFinance}
              onChange={e => update('confirmedFinance', e.target.value)}
              className="input text-sm"
            >
              <option value="pending">待确认</option>
              <option value="confirmed">已确认</option>
            </select>
          </div>
          {form.confirmedFinance === 'confirmed' && (
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">财务确认日期</label>
              <input
                type="date"
                value={form.confirmedFinanceDate}
                onChange={e => update('confirmedFinanceDate', e.target.value)}
                className="input text-sm"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">回款凭证</label>
            <input
              type="text"
              value={form.paymentVoucher}
              onChange={e => update('paymentVoucher', e.target.value)}
              className="input text-sm"
              placeholder="请输入回款凭证编号或上传"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">客户付款账户</label>
            <input
              type="text"
              value={form.customerAccount}
              onChange={e => update('customerAccount', e.target.value)}
              className="input text-sm"
              placeholder="请输入客户付款账户"
            />
          </div>
        </div>
      </div>

      <div className="card space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">其他信息</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">申请时间</label>
            <input
              type="date"
              value={form.applyDate}
              onChange={e => update('applyDate', e.target.value)}
              className="input text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-gray-500 mb-1">备注</label>
            <textarea
              value={form.remark}
              onChange={e => update('remark', e.target.value)}
              className="input text-sm"
              rows={3}
              placeholder="请输入备注"
            />
          </div>
        </div>
      </div>

      {!isEdit && createResultUncertain && (
        <p role="alert" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          无法确认本次回款是否已登记。请先在新标签页<a href={`${basePath}/collections`} target="_blank" rel="noopener noreferrer" className="font-medium underline">核对回款列表</a>，避免重复登记。
        </p>
      )}
      <div className="flex items-center justify-end gap-3">
        <button onClick={goBack} className="btn-secondary text-sm">取消</button>
        <button
          onClick={handleSave}
          disabled={saving}
          className="btn-primary text-sm inline-flex items-center gap-1.5"
        >
          <Save size={15} />
          {saving ? '保存中...' : '保存'}
        </button>
      </div>
    </div>
  )
}
