// ============================================================
// RBAC 存储层
// 菜单角色由服务端提供；本机员工资料不参与权限判定。
// 支持企微通讯录同步（预留接口）
// ============================================================

import {
  Role,
  Employee,
  DEFAULT_EMPLOYEES,
  ALL_MENU_PERMISSIONS,
  DEFAULT_ROLES,
} from '../types/rbac'

import { getCurrentUser } from './authService'
import { addTrashItem } from './trashStore'
import { ADMIN_ONLY_PATHS, getViewMode } from './viewModeStore'

import { api } from './api'

// 团队复用资产：对所有已登录用户可见（后端仍按角色管控写入/设置）
const PUBLIC_PATHS = new Set<string>([
  '/tools/feishu-wiki',
  '/approvals/inbox',
])

const EMPLOYEES_KEY = 'holang_rbac_employees'
let current: { session: string; role: Role; code: string } | null = null
let generation = 0

export function resetRole() {
  generation++
  current = null
}

export async function refreshCurrentRole() {
  const request = ++generation
  const session = localStorage.getItem('oa_token')
  if (!session) throw new Error('未登录')
  const res = await api.get<{ id: string; role: string; menuRole: Role }>('/rbac/me')
  if (request !== generation || session !== localStorage.getItem('oa_token')) return
  if (res.code !== 0 || !res.data?.menuRole || res.data.id !== getCurrentUser()?.id) throw new Error('读取角色权限失败')
  current = { session, code: res.data.role, role: res.data.menuRole }
}

export async function getAllRoles(): Promise<Role[]> {
  const res = await api.get<Role[]>('/rbac/roles?view=menus')
  if (res.code !== 0 || !Array.isArray(res.data)) throw new Error('读取角色列表失败')
  return res.data
}

export async function updateRole(role: Role) {
  const { menuPermissions, actionPermissions, canCreateOwnExportDraft, canReviewDirectExports } = role
  const res = await api.put('/rbac/roles/' + encodeURIComponent(role.id), {
    menuPermissions, actionPermissions, canCreateOwnExportDraft, canReviewDirectExports,
  })
  if (res.code !== 0) throw new Error(res.message || '角色保存失败')
}

// 员工 CRUD
// ============================================================

function loadEmployees(): Employee[] {
  try {
    const raw = localStorage.getItem(EMPLOYEES_KEY)
    if (!raw) return [...DEFAULT_EMPLOYEES]
    const parsed = JSON.parse(raw) as any[]
    // 迁移：旧版 department 是 string，新版 departments 是 string[]
    const migrated = parsed.map((e) => ({
      ...e,
      departments: Array.isArray(e.departments)
        ? e.departments
        : e.department
        ? [e.department]
        : [],
    })) as Employee[]
    return migrated
  } catch {
    return [...DEFAULT_EMPLOYEES]
  }
}

function saveEmployees(employees: Employee[]) {
  localStorage.setItem(EMPLOYEES_KEY, JSON.stringify(employees))
}

export function getAllEmployees(): Employee[] {
  return loadEmployees()
}

export function getEmployeeByUserId(userId: string): Employee | undefined {
  return loadEmployees().find((e) => e.userId === userId)
}

export function createEmployee(emp: Employee) {
  const employees = loadEmployees()
  if (employees.find((e) => e.userId === emp.userId)) return
  employees.push(emp)
  saveEmployees(employees)
}

export function updateEmployee(id: string, patch: Partial<Employee>) {
  const employees = loadEmployees()
  const idx = employees.findIndex((e) => e.id === id)
  if (idx === -1) return
  employees[idx] = { ...employees[idx], ...patch, updatedAt: new Date().toISOString() }
  saveEmployees(employees)
}

export function deleteEmployee(id: string) {
  let employees = loadEmployees()
  // Before deletion, save to trash
  const target = employees.find(e => e.id === id)
  if (target) {
    addTrashItem({
      type: 'employee',
      name: target.name,
      data: target,
      storeKey: EMPLOYEES_KEY,
    })
  }
  employees = employees.filter((e) => e.id !== id)
  saveEmployees(employees)
}

// ============================================================
// 企微同步接口（预留）
// ============================================================

/**
 * 从企微通讯录同步员工
 * 实际对接时，调用企微 API 获取通讯录，然后调用此函数更新本地
 */
export function syncEmployeesFromWecom(wecomUsers: { userId: string; name: string; departments: string[]; status: 'active' | 'inactive' }[]) {
  const employees = loadEmployees()
  const now = new Date().toISOString()

  for (const wu of wecomUsers) {
    const existing = employees.find((e) => e.wecomUserId === wu.userId)
    if (existing) {
      // 更新现有员工
      existing.name = wu.name
      existing.departments = wu.departments
      existing.status = wu.status
      existing.updatedAt = now
    } else {
      // 新增员工（默认分配 viewer 角色）
      employees.push({
        id: 'emp_' + wu.userId,
        userId: wu.userId,
        name: wu.name,
        nameEn: '',
        email: '',
        phone: '',
        departments: wu.departments,
        roleId: 'viewer',
        status: wu.status,
        wecomUserId: wu.userId,
        createdAt: now,
        updatedAt: now,
      })
    }
  }

  // 标记企微已删除的员工为 inactive
  for (const emp of employees) {
    if (emp.wecomUserId) {
      const found = wecomUsers.find((w) => w.userId === emp.wecomUserId)
      if (!found) {
        emp.status = 'inactive'
        emp.updatedAt = now
      }
    }
  }

  saveEmployees(employees)
}

/**
 * 获取当前登录员工信息
 */
export function getCurrentEmployee(): Employee | null {
  try {
    const user = JSON.parse(localStorage.getItem('holang_user') || '{}')
    if (!user.userId) return null
    const emp = getEmployeeByUserId(user.userId)
    return emp || null
  } catch {
    return null
  }
}

export function getCurrentRole(): Role | null {
  return current && current.session === localStorage.getItem('oa_token') ? current.role : null
}

/**
 * 子路由继承父级基础路由权限。
 * 例：/domestic/customers/new、/domestic/customers/:id/edit → /domestic/customers
 *     /dashboard/my-flows → /dashboard
 */
export function getBaseRoute(path: string): string {
  if (path === '/dashboard' || path.startsWith('/dashboard/')) return '/dashboard'
  const segs = path.split('/').filter(Boolean)
  if (segs.length <= 1) return '/' + (segs[0] ?? '')
  return '/' + segs[0] + '/' + segs[1]
}

/**
 * 页面级访问控制核心判定（路由层 + 渲染层共用）。
 * 规则：
 *   - 公开路径（团队复用资产）：已登录即可访问
 *   - 配置层路由（ADMIN_ONLY_PATHS）：仅管理员身份(admin viewMode) + 管理员角色可达
 *   - 管理员角色：开放全部
 *   - 其他角色：仅 menuPermissions 显式包含的路由（含子路由继承）
 *   - 角色解析失败/为空：拒绝（最小权限）
 */
export function canAccessPage(path: string): boolean {
  const role = getCurrentRole()
  path = path.replace(/\/+$/, '') || '/'
  if (PUBLIC_PATHS.has(path)) {
    if (!role) return false
    const builtin = DEFAULT_ROLES.find(base => base.id === role.id)
    return !builtin?.menuPermissions.some(route => route === path) || role.menuPermissions.some(route => route === path)
  }
  if (ADMIN_ONLY_PATHS.has(path) || ADMIN_ONLY_PATHS.has(getBaseRoute(path))) {
    return getViewMode() === 'admin' && role?.id === 'admin'
  }
  if (!role) return false
  if (current?.code === 'EXTERNAL_LEAD' && /^\/export\/(orders|customers)(\/|$)/.test(path)) {
    return role.canReviewDirectExports === true && role.actionPermissions.includes('view') &&
      /^\/export\/(orders|customers)(\/(?!new$)[^/]+)?$/.test(path)
  }
  if (role.id === 'admin') return true
  if (!role.actionPermissions.includes('view')) return false
  if (current?.code === 'EXTERNAL_SALES' && role.canCreateOwnExportDraft &&
      role.actionPermissions.includes('view') && role.actionPermissions.includes('create') &&
      (path === '/export/opportunities' || path === '/export/orders/new')) return true
  if (path.endsWith('/new') && !role.actionPermissions.includes('create')) return false
  if (path.endsWith('/edit') && !role.actionPermissions.includes('edit')) return false
  const perms = role.menuPermissions as ReadonlyArray<string>
  return perms.includes(path) || perms.includes(getBaseRoute(path))
}

/**
 * 当前角色可访问的全部菜单路由（用于导航收敛/调试）。
 */
export function getAccessibleRoutes(): string[] {
  const role = getCurrentRole()
  if (!role) return []
  return ALL_MENU_PERMISSIONS.map(item => item.route).filter(canAccessPage)
}

/**
 * 检查当前用户是否是管理员
 */
export function isCurrentUserAdmin(): boolean {
  const role = getCurrentRole()
  return role?.id === 'admin'
}

/**
 * 检查当前用户是否可以编辑某条记录
 * 管理员可编辑所有，其他按 dataScope 控制
 */
export function canEditRecord(recordOwnerId?: string): boolean {
  const role = getCurrentRole()
  if (!role) return false
  if (role.id === 'admin') return true
  if (!role.actionPermissions.includes('edit')) return false
  if (role.dataScope === 'all') return true

  return !!recordOwnerId && role.dataScope !== 'none' && getCurrentUser()?.id === recordOwnerId
}

