export * from '../../../../backend/src/constants/rbac-menu'

export interface Employee {
  id: string
  userId: string         // 登录用户名
  name: string           // 姓名
  nameEn: string
  email: string
  phone: string
  departments: string[]  // 所属部门（可多个，对应企微部门）
  roleId: string         // 分配的角色 ID
  status: 'active' | 'inactive'  // 在职/离职
  wecomUserId: string    // 企微 UserID（用于同步）
  createdAt: string
  updatedAt: string
}

// 默认员工（预置管理员）
export const DEFAULT_EMPLOYEES: Employee[] = [
  {
    id: 'emp_admin',
    userId: 'admin',
    name: '刘世光',
    nameEn: 'Liu Shiguang',
    email: 'liu@holangchina.com',
    phone: '138****1234',
    departments: ['管理部'],
    roleId: 'admin',
    status: 'active',
    wecomUserId: 'Holang',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
]
