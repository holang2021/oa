const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const express = require('express')
const jwt = require('jsonwebtoken')
const { once } = require('node:events')

const root = path.resolve(__dirname, '../../..')
const temp = fs.mkdtempSync('F:/Codex/Temp/m2-rbac-')
const file = path.join(temp, 'fixture.sqlite')
let db = new DatabaseSync(file)
const ddl = fs.readFileSync(path.join(root, 'backend/sql/setup_rbac_menu.sql'), 'utf8')
const secret = randomBytes(32)
const sessions = new Map()
const storage = { getItem: key => sessions.get(key) ?? null }
const load = (relative, allowed) => {
  const source = fs.readFileSync(path.join(root, relative), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
  const result = {}
  Function('exports','require','process','localStorage',code)(result, name => {
    if (!Object.hasOwn(allowed, name)) throw new Error('Unapproved test import: ' + name)
    return allowed[name]
  }, { env: { JWT_SECRET: secret } }, storage)
  return result
}
const account = async ({ where }) => db.prepare('SELECT * FROM users WHERE id=?').get(where.id)
const prisma = {
  user: { findUnique: account, findUniqueOrThrow: account },
  $queryRaw: (parts,...values) => db.prepare(parts.join('?')).all(...values),
  $executeRaw: (parts,...values) => db.prepare(parts.join('?')).run(...values),
}
const defaults = load('backend/src/constants/rbac-menu.ts', {})
const roles = load('backend/src/constants/roles.ts', { zod: require('zod') })
const service = load('backend/src/services/rbac-menu.service.ts', {
  '../constants/rbac-menu': defaults, '../config/database': { prisma },
})
const policyGuard = load('backend/src/middleware/rbac-menu.ts', { '../services/rbac-menu.service': service })
const auth = load('backend/src/middleware/auth.ts', { jsonwebtoken: jwt, './rbac-menu': policyGuard,
  '@prisma/client': { PrismaClient: class { constructor() { return prisma } } }, '../constants/roles': roles })
const guard = load('backend/src/middleware/rbac.ts', { '../constants/roles': roles, './rbac-menu': policyGuard })
const controller = load('backend/src/controllers/rbac.controller.ts', {
  '../services/rbac-menu.service': service, '../config/database': { prisma }, '../constants/roles': roles,
  '../services/rbac-sync.service': {getRoleMatrix: () => ({roles: roles.listRolePermissions(), systemOfRecord:'OA'})}, '../services/audit.service': {}, '../repositories/audit-log.repository': {},
})
const routes = load('backend/src/routes/rbac.routes.ts', { express, '../middleware/auth': auth,
  '../middleware/rbac': guard, '../constants/roles': roles, '../controllers/rbac.controller': controller })
const app = express()
app.use('/api/v1/rbac', express.json(), routes.default)
for (const [resource, method, route] of [
  ['products','get','/'], ['orders','put','/:id'], ['orders','get','/:id'], ['orders','post','/:id/first-confirmation'], ['customers','get','/:id'],
  ['orders','post','/'], ['orders','get','/export-handoff/:id'], ['opportunities','get','/'],
]) {
  const router = express.Router()
  router[method](route, auth.authenticate, (req,res) => res.sendStatus(204))
  app.use('/api/v1/' + resource, router)
}
app.get('/api/v1/probe/export', auth.authenticate, guard.requireExporter, (req,res) => res.sendStatus(204))
app.use((err, req, res, next) => res.status(500).json({ code: 500 }))
async function main() {
  db.exec(ddl); db.exec(ddl)
  db.exec('CREATE TABLE users(id TEXT PRIMARY KEY, name TEXT, role TEXT, isActive INT)')
  for (const role of ['ADMIN','EXTERNAL_LEAD','EXTERNAL_SALES','FINANCE','UNKNOWN']) {
    db.prepare('INSERT INTO users VALUES(?,?,?,1)').run(role, role, role)
  }
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port + '/api/v1'
  const token = id => jwt.sign({ id }, secret)
  async function call(route, session, body, method) {
    return fetch(origin + route, { method: method || (body ? 'PUT' : 'GET'), headers: {
      ...(session ? { authorization: 'Bearer ' + session } : {}), 'content-type':'application/json',
    }, body: body ? JSON.stringify(body) : undefined })
  }
  const admin = token('ADMIN'), lead = token('EXTERNAL_LEAD'), finance = token('FINANCE')
  const update = { menuPermissions: ['/dashboard'], actionPermissions: ['view'], canReviewDirectExports: false }
  try {
    assert.equal((await call('/rbac/me')).status, 401)
    assert.equal((await call('/rbac/roles?view=menus', lead)).status, 403)
    const save = (id, session, policy) => call('/rbac/roles/' + id, session, policy)
    assert.equal((await save('sales_manager', lead, update)).status, 403)
    const legacy = (await (await call('/rbac/roles', admin)).json()).data
    assert.ok(Array.isArray(legacy.roles) && !Array.isArray(legacy))
    assert.equal((await call('/rbac/roles', finance)).status, 403)
    const before = (await (await call('/rbac/roles?view=menus', admin)).json()).data
    for (const [id, hidden] of [['sales_manager',['/analytics/customers','/analytics/opportunities']],
      ['finance',['/erp/ar','/erp/ap','/erp/invoices']]]) {
      const role = before.find(row => row.id === id)
      for (const route of hidden) {
        assert.ok(!role.menuPermissions.includes(route))
        assert.equal((await save(id, admin, { menuPermissions: [route], actionPermissions: ['view'],
          ...(id === 'sales_manager' ? { canReviewDirectExports: true } : {}) })).status, 400)
      }
    }
    for (const body of [{...update, dataScope:'all'}, {...update, canReviewDirectExports:'true'},
      {...update, actionPermissions:['delete']}, {...update, menuPermissions:['/tools/config']}]) {
      assert.equal((await save('sales_manager', admin, body)).status, 400)
    }
    assert.equal((await save('admin', admin, update)).status, 400)
    assert.equal((await save('unknown', admin, update)).status, 400)
    const me = async session => (await (await call('/rbac/me', session)).json()).data
    assert.equal((await call('/probe/export', finance)).status, 204)
    assert.equal((await me(lead)).menuRole.canReviewDirectExports, true)
    assert.equal((await me(token('UNKNOWN'))).menuRole.id, 'viewer')
    assert.equal((await call('/orders/example/first-confirmation', lead, {}, 'POST')).status, 204)
    assert.equal((await save('sales_manager', admin, update)).status, 200)
    assert.equal((await call('/orders/example/first-confirmation', lead, {}, 'POST')).status, 403)
    assert.equal((await call('/customers/example', lead)).status, 403)
    assert.equal((await call('/products', lead)).status, 403)
    assert.equal((await call('/orders/example', finance)).status, 204)
    assert.equal((await save('finance', admin, {menuPermissions:['/domestic/orders'],actionPermissions:['view']})).status, 200)
    assert.equal((await call('/orders/example', finance)).status, 204)
    assert.equal((await call('/orders/example', finance, {})).status, 403)
    const sales = token('EXTERNAL_SALES')
    assert.equal((await call('/orders', sales, {}, 'POST')).status, 204)
    assert.equal((await save('sales', admin, {menuPermissions: ['/dashboard'],actionPermissions:['view','create'],canCreateOwnExportDraft:false})).status, 200)
    assert.equal((await call('/orders', sales, {}, 'POST')).status, 403)
    assert.equal((await call('/orders/export-handoff/example', sales)).status, 403)
    assert.equal((await call('/opportunities', sales)).status, 403)
    db.close(); db = new DatabaseSync(file); db.exec(ddl)
    assert.deepEqual((await me(lead)).menuRole.menuPermissions, ['/dashboard'])
    assert.deepEqual((await me(finance)).menuRole.menuPermissions, ['/domestic/orders'])
    assert.equal((await call('/probe/export', lead)).status, 403)
    assert.equal((await call('/probe/export', finance)).status, 403)
    assert.equal((await save('finance', admin, {menuPermissions: [],actionPermissions: ['view']})).status, 200)
    assert.equal((await call('/probe/export', finance)).status, 403)
    assert.equal((await me(finance)).permissions.canExport, false)
    const front = load('packages/oa/src/services/rbacStore.ts', {
      '../types/rbac': defaults, './api': { api: { get: async route => (await call(route, storage.getItem('oa_token'))).json(),
        put: async (route, body) => (await call(route, storage.getItem('oa_token'), body)).json() } },
      './authService': { getCurrentUser: () => ({id:'EXTERNAL_LEAD'}) }, './trashStore': {},
      './viewModeStore': { ADMIN_ONLY_PATHS: new Set(['/tools/config']), getViewMode: () => 'admin' },
    })
    sessions.set('holang_rbac_roles', JSON.stringify([{id:'sales_manager',menuPermissions:['/products']}]))
    sessions.set('holang_rbac_employees', JSON.stringify([{userId:'EXTERNAL_LEAD',roleId:'admin'}]))
    sessions.set('oa_token',lead)
    assert.equal(front.getCurrentRole(), null)
    await front.refreshCurrentRole()
    assert.equal(front.getCurrentRole().id, 'sales_manager')
    assert.equal(front.canAccessPage('/dashboard'), true)
    for (const route of ['/products','/tools/config','/analytics/customers','/export/orders']) assert.equal(front.canAccessPage(route), false)
    sessions.set('oa_token', finance)
    assert.equal(front.getCurrentRole(), null)
    sessions.set('oa_token', admin)
    const adminView = await front.getAllRoles()
    await front.updateRole({...adminView.find(role => role.id === 'sales_manager'), menuPermissions:[], actionPermissions:[]})
    sessions.set('oa_token', lead)
    await front.refreshCurrentRole()
    assert.equal(front.canAccessPage('/dashboard'), false)
    assert.deepEqual((await me(lead)).menuRole.actionPermissions, [])
    db.exec("UPDATE rbac_menu_config SET policy='{}'")
    assert.equal((await call('/rbac/me', lead)).status, 500)
    console.log('PASS: RBAC HTTP / SQLite reopen / defaults / five hidden routes / guarded writes / frontend stale cache / corrupt policy')
  } finally { await new Promise(resolve => server.close(resolve)); db.close() }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
