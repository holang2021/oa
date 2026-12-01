import { useEffect, useState } from 'react'
import { api } from '../services/api'

type Employee = { id: string; name: string; department: string | null; isActive: boolean }
type Line = { overrideActive: boolean; wecomManagerId: string | null; overrideManagerId: string | null; effectiveManagerId: string | null }

export default function ReportingLineEditor({ employee, onClose }: { employee: Employee; onClose: () => void }) {
  const [users, setUsers] = useState<Employee[]>([])
  const [line, setLine] = useState<Line | null>(null)
  const [mode, setMode] = useState('FOLLOW_WECOM')
  const [manager, setManager] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const endpoint = `/users/${encodeURIComponent(employee.id)}/reporting-line`
  useEffect(() => {
    let active = true
    Promise.all([api.get<Line>(endpoint), api.get<Employee[]>('/users')]).then(([result, candidates]) => {
      if (!active) return
      if (result.code !== 0 || !result.data || !Array.isArray(candidates.data)) { setMessage('无法读取汇报关系，不可保存。'); return }
      setLine(result.data); setUsers(candidates.data)
      setMode(result.data.overrideActive ? 'OA_OVERRIDE' : 'FOLLOW_WECOM')
      setManager(result.data.overrideManagerId ?? '')
    }).catch(() => { if (active) setMessage('读取失败，不可保存。') })
    return () => { active = false }
  }, [endpoint])
  const label = (id: string | null) => users.find(user => user.id === id)?.name || (id ? '原账号不可用' : '未指定')
  async function save() {
    if (!line || busy) return
    setBusy(true)
    try {
      const result = await api.put<Line>(endpoint, mode === 'FOLLOW_WECOM' ? { mode } : { mode, managerId: manager || null })
      if (result.code !== 0 || !result.data) { setMessage(result.message || '未能保存。'); return }
      setLine(result.data); setMessage('已保存直属上级。')
    } finally { setBusy(false) }
  }
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
    <section role="dialog" aria-label="直属上级" className="card w-full max-w-md space-y-4 p-5">
      <h2 className="font-bold">直属上级 · {employee.name}</h2>
      {line && <p>企微来源：{label(line.wecomManagerId)}；当前生效：{label(line.effectiveManagerId)}</p>}
      <label className="block">生效方式<select className="input" disabled={!line || busy} value={mode} onChange={event => setMode(event.target.value)}>
        <option value="FOLLOW_WECOM">跟随企微（取消 OA 覆盖）</option><option value="OA_OVERRIDE">OA 管理员指定</option>
      </select></label>
      {mode === 'OA_OVERRIDE' && <label className="block">指定直属上级<select className="input" value={manager} disabled={busy} onChange={event => setManager(event.target.value)}>
        <option value="">明确无直属上级</option>
        {users.filter(user => user.isActive && user.id !== employee.id).map(user => <option key={user.id} value={user.id}>{user.name} · {user.department || '未分部门'} · {user.id}</option>)}
      </select></label>}
      <p className="text-xs text-gray-500">OA 覆盖不会被企微同步覆盖，也不会回写企微。更换上级会改变团队数据的可见范围。</p>
      {message && <p role="status">{message}</p>}
      <div className="flex justify-end gap-2"><button className="btn-secondary" disabled={busy} onClick={onClose}>关闭</button>
        <button className="btn-primary" disabled={!line || busy} onClick={save}>保存直属上级</button></div>
    </section>
  </div>
}
