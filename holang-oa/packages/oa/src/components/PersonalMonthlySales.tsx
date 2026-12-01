import { useEffect, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useI18n } from '../i18n/I18nContext'
import { getMyMonthlySales } from '../services/dashboardService'

type ReadState = { status: 'loading' | 'error' } | { status: 'ready'; data: Awaited<ReturnType<typeof getMyMonthlySales>> }

function MonthlyFigures() {
  const { lang, t } = useI18n()
  const [attempt, setAttempt] = useState(0)
  const [read, setRead] = useState<ReadState>({ status: 'loading' })
  useEffect(() => {
    let active = true
    getMyMonthlySales().then(data => {
      if (active) setRead({ status: 'ready', data })
    }).catch(() => { if (active) setRead({ status: 'error' }) })
    return () => { active = false }
  }, [attempt])

  return <section aria-label={t('dash.myConfirmedNet')} className="space-y-1 border-t border-gray-100 pt-3 text-sm">
    <h3 className="font-semibold text-gray-800">{t('dash.myConfirmedNet')}</h3>
    <p className="text-xs text-gray-500">{t('dash.myConfirmedBasis')}</p>
    {read.status === 'loading' && <p role="status">{t('dash.myConfirmedLoading')}</p>}
    {read.status === 'error' && <div className="flex flex-wrap items-center gap-2">
      <p role="alert">{t('dash.myConfirmedError')}</p>
      <button type="button" className="btn-secondary text-xs" onClick={() => {
        setRead({ status: 'loading' })
        setAttempt(value => value + 1)
      }}>{t('dash.myConfirmedRetry')}</button>
    </div>}
    {read.status === 'ready' && <>
      {read.data.pendingReview > 0 && <p className="text-amber-700">{t('dash.myConfirmedPending')}{read.data.pendingReview}</p>}
      {read.data.amounts.length > 0 ? <>
        {read.data.pendingReview > 0 && <p className="text-xs text-gray-500">{t('dash.myConfirmedPartial')}</p>}
        <ul className="flex flex-wrap gap-x-4 gap-y-1 font-medium tabular-nums">
          {read.data.amounts.map(([currency, amount]) => <li key={currency}>{currency} {amount.toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN', { maximumFractionDigits: 6 })}</li>)}
        </ul>
      </> : read.data.pendingReview === 0 && <p>{t('dash.myConfirmedEmpty')}</p>}
    </>}
  </section>
}

export default function PersonalMonthlySales() {
  const { user } = useAuth()
  if (!user || !['INTERNAL_SALES', 'EXTERNAL_SALES', 'SALES'].includes(user.role.toUpperCase())) return null
  return <MonthlyFigures key={user.id} />
}
