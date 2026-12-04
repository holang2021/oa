import { DEFAULT_ROLES, Role } from '../constants/rbac-menu'
import { prisma } from '../config/database'

const aliases: Record<string, string> = {
  INTERNAL_SALES: 'sales', EXTERNAL_SALES: 'sales', SALES: 'sales',
  INTERNAL_LEAD: 'sales_manager', EXTERNAL_LEAD: 'sales_manager', MANAGER: 'sales_manager',
  READONLY_AUDIT: 'viewer', AFTER_SALES: 'viewer',
}

export function menuRoleId(raw: string) {
  if (raw !== 'ADMIN' && raw?.toUpperCase() === 'ADMIN') return 'viewer'
  const code = String(raw || '').toUpperCase()
  return aliases[code] ?? (DEFAULT_ROLES.some(role => role.id === code.toLowerCase()) ? code.toLowerCase() : 'viewer')
}

type Policy = Pick<Role, 'menuPermissions' | 'actionPermissions' | 'canCreateOwnExportDraft' | 'canReviewDirectExports'>

export function validatePolicy(id: string, body: unknown): Policy | null {
  const base = DEFAULT_ROLES.find(role => role.id === id)
  if (!base || id === 'admin' || !body || typeof body !== 'object' || Array.isArray(body)) return null
  const obj = body as Record<string, unknown>
  if (Object.keys(obj).some(key => !['menuPermissions','actionPermissions','canCreateOwnExportDraft','canReviewDirectExports'].includes(key))) return null
  const subset = (value: unknown, allowed: readonly string[]) =>
    Array.isArray(value) && value.length <= allowed.length && new Set(value).size === value.length && value.every(item => allowed.includes(item))
  if (!subset(obj.menuPermissions, base.menuPermissions) || !subset(obj.actionPermissions, base.actionPermissions)) return null
  for (const key of ['canCreateOwnExportDraft','canReviewDirectExports'] as const) {
    if (base[key] ? typeof obj[key] !== 'boolean' : obj[key] !== undefined) return null
  }
  return obj as Policy
}

type Row = { role_id: string; policy: string }
function effective(base: Role, row?: Row): Role {
  if (!row) return base
  const policy = validatePolicy(base.id, JSON.parse(row.policy))
  if (!policy) throw new Error('角色配置无效')
  return { ...base, ...policy }
}

export async function getMenuRoles() {
  const rows = await prisma.$queryRaw<Row[]>`SELECT role_id, policy FROM rbac_menu_config`
  return DEFAULT_ROLES.map(base => effective(base, rows.find(row => row.role_id === base.id)))
}

async function readPolicy(raw: string) {
  const id = menuRoleId(raw)
  const rows = await prisma.$queryRaw<Row[]>`SELECT role_id, policy FROM rbac_menu_config WHERE role_id = ${id}`
  return { base: DEFAULT_ROLES.find(base => base.id === id)!, row: rows[0] }
}

export async function getMenuRole(raw: string) {
  const { base, row } = await readPolicy(raw)
  return effective(base, row)
}

export async function readBusinessPolicy(raw: string) {
  const { base, row } = await readPolicy(raw)
  return { base, role: effective(base, row), configured: !!row }
}

export async function getAccountMenuRole(userId: string) {
  const account = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } })
  return getMenuRole(account.role)
}

export async function writeMenuRole(id: string, policy: Policy) {
  const payload = JSON.stringify(policy)
  await prisma.$executeRaw`INSERT INTO rbac_menu_config(role_id, policy) VALUES (${id}, ${payload})
    ON CONFLICT(role_id) DO UPDATE SET policy = excluded.policy`
  return effective(DEFAULT_ROLES.find(base => base.id === id)!, { role_id: id, policy: payload })
}
