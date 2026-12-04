import type { Request, Response, NextFunction, RequestHandler } from 'express'
import type { ActionPermission, MenuRoute } from '../constants/rbac-menu'
import { getAccountMenuRole, readBusinessPolicy } from '../services/rbac-menu.service'

type Requirement = {
  actions: readonly ActionPermission[]
  menu?: MenuRoute
  capability?: 'canReviewDirectExports' | 'canCreateOwnExportDraft'
  onlyRole?: string
}

export function requireMenuPolicy(requirement: Requirement): RequestHandler {
  return async (req, res, next) => {
    const actor = req.user
    if (!actor) { res.status(401).json({ code: 401, message: '未认证' }); return }
    if (actor.role === 'ADMIN' || (requirement.onlyRole && actor.role !== requirement.onlyRole)) return next()
    try {
      const policy = await getAccountMenuRole(actor.id)
      if (!requirement.actions.every(action => policy.actionPermissions.includes(action)) ||
          (requirement.menu && !policy.menuPermissions.includes(requirement.menu)) ||
          (requirement.capability && !policy[requirement.capability])) {
        res.status(403).json({ code: 403, message: '角色配置未授予此操作' }); return
      }
      return next()
    } catch (error) { return next(error) }
  }
}

const businessMenus: Record<string, readonly MenuRoute[]> = {
  customers: ['/domestic/customers','/export/customers'],
  opportunities: ['/domestic/opportunities','/export/opportunities'],
  orders: ['/domestic/orders','/export/orders'],
  leads: ['/domestic/leads','/export/leads'],
  payments: ['/domestic/collections','/export/collections'],
  quotes: ['/domestic/quotations'],
  deliveries: ['/domestic/deliveries'],
  products: ['/products'], dashboard: ['/dashboard'],
  'dealer-reports': ['/dealer-reports'], partners: ['/partners'],
  pi: ['/export/proforma-invoices'], 'export-docs': ['/export/export-docs'],
  invoices: ['/erp/invoices'],
}

function businessAction(method: string, route: string): ActionPermission {
  if (/^\/export\//.test(route)) return 'export'
  if (method === 'HEAD' || method === 'GET' || route === '/preview' || route === '/ai-lookup') return 'view'
  if (method === 'DELETE') return 'delete'
  if (route === '/import') return 'import'
  if (/\/(approve|confirm|first-confirmation|review|reject)$/.test(route)) return 'approve'
  if (method === 'POST' && !/\/(claim|return|resubmit|sync)$/.test(route)) return 'create'
  return 'edit'
}

export async function enforceExternalWorkflowPolicy(req: Request, res: Response, next: NextFunction, rawRole: string) {
  const resource = req.baseUrl.split('/').filter(Boolean).pop()?.toLowerCase()
  const menus = resource && businessMenus[resource]
  if (!menus || req.user?.role === 'ADMIN') return next()
  const route = req.path.replace(/\/+$/, '').toLowerCase()
  const read = req.method === 'GET' || req.method === 'HEAD'
  const team = req.user?.role === 'EXTERNAL_LEAD' && (
    (resource === 'orders' && req.method === 'POST' && /^\/[^/]+\/first-confirmation$/.test(route)) ||
    (read && (resource === 'orders' || resource === 'customers') && /^(?:\/[^/]+)?$/.test(route)))
  const draft = req.user?.role === 'EXTERNAL_SALES' && (
    (resource === 'orders' && ((read && route.startsWith('/export-handoff/')) || (req.method === 'POST' && !route))) ||
    (resource === 'opportunities' && read && !route))
  try {
    const policy = await readBusinessPolicy(rawRole)
    const governed = menus.filter(menu => policy.base.menuPermissions.includes(menu))
    const actions = policy.role.actionPermissions
    const blockedWorkflow = (team && !policy.role.canReviewDirectExports) ||
      (draft && (!policy.role.canCreateOwnExportDraft || !actions.includes('create')))
    const document = resource === 'pi' || resource === 'export-docs'
    const blockedAction = (policy.configured || team || draft) &&
      (!actions.includes('view') || !actions.includes(businessAction(req.method, route)))
    const blockedMenu = policy.configured && (document ? !menus.some(menu => policy.role.menuPermissions.includes(menu)) :
      !team && !draft && governed.length && !governed.some(menu => policy.role.menuPermissions.includes(menu)))
    if (blockedWorkflow || blockedAction || blockedMenu) {
      return res.status(403).json({ code: 403, message: '角色配置未授予此操作' })
    }
    return next()
  } catch (error) { return next(error) }
}
