import { describe, it, expect } from 'vitest'
import { DEFAULT_ROLES } from '../constants/rbac-menu'
import { menuRoleId } from '../services/rbac-menu.service'

describe('rbac-menu.service: 外销/内销角色菜单路由映射', () => {
  it('按外销/内销正确映射到各自默认角色 ID', () => {
    expect(menuRoleId('EXTERNAL_SALES')).toBe('external_sales')
    expect(menuRoleId('EXTERNAL_LEAD')).toBe('external_lead')
    expect(menuRoleId('INTERNAL_SALES')).toBe('sales')
    expect(menuRoleId('INTERNAL_LEAD')).toBe('sales_manager')
  })

  it('external_sales 与 external_lead 仅包含外销业务路由且不含内销或 /partners 路由', () => {
    const extSales = DEFAULT_ROLES.find(role => role.id === 'external_sales')
    const extLead = DEFAULT_ROLES.find(role => role.id === 'external_lead')

    expect(extSales).toBeDefined()
    expect(extLead).toBeDefined()
    expect(extSales!.canCreateOwnExportDraft).toBe(true)
    expect(extLead!.canReviewDirectExports).toBe(true)

    const requiredExportRoutes = [
      '/export/customers',
      '/export/orders',
      '/export/proforma-invoices',
      '/export/export-docs',
      '/export/opportunities',
      '/export/collections',
    ]

    for (const role of [extSales!, extLead!]) {
      for (const route of requiredExportRoutes) {
        expect(role.menuPermissions).toContain(route)
      }
      expect(role.menuPermissions.some(route => route.startsWith('/domestic/'))).toBe(false)
      expect(role.menuPermissions).not.toContain('/partners')
    }
  })
})
