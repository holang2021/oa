const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { DatabaseSync } = require('node:sqlite')

test('mounted RBAC and document ownership intersect at real PI / CI / PL HTTP endpoints', async context => {
  const dir = fs.mkdtempSync('F:/Codex/Temp/rbac-doc-policy-')
  const file = path.join(dir, 'synthetic.sqlite')
  for (const method of ['readFileSync','openSync','statSync','existsSync','accessSync']) {
    const original = fs[method]
    fs[method] = function(target, ...args) {
      if (typeof target === 'string' && /(^|[\\/])(\.env(?:\..*)?|FIRST_LOGIN_HANDOFF\.txt|[^\\/]+\.db(?:-\w+)?)$/i.test(target)) {
        throw new Error('Forbidden fixture access')
      }
      return original.call(this, target, ...args)
    }
    context.after(() => { fs[method] = original })
  }
  const generated = path.dirname(require.resolve('.prisma/client/index.js'))
  const source = fs.readFileSync(path.join(generated, 'index.js'), 'utf8')
  const locations = /"relativeEnvPaths":\s*\{[^{}]*\}/g
  assert.equal(source.match(locations)?.length, 1)
  fs.copyFileSync(path.join(generated, 'schema.prisma'), path.join(dir, 'schema.prisma'))
  const synthetic = new Module(path.join(dir, 'synthetic-client.cjs'), module)
  synthetic.filename = synthetic.id
  synthetic.paths = module.paths
  process.env.DATABASE_URL = 'file:' + file.replaceAll('\\', '/')
  process.env.PRISMA_QUERY_ENGINE_LIBRARY = path.join(generated, 'query_engine-windows.dll.node')
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  synthetic._compile(source.replace(locations, '"relativeEnvPaths":{"rootEnvPath":null,"schemaEnvPath":null}'), synthetic.filename)
  const clients = []
  const Client = synthetic.exports.PrismaClient
  synthetic.exports.PrismaClient = class extends Client {
    constructor(...args) { super(...args); clients.push(this) }
  }
  require.cache[require.resolve('@prisma/client')] = synthetic
  const ts = require('typescript')
  require.extensions['.ts'] = (loaded, filename) => loaded._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
  const backend = path.resolve(__dirname, '../..')
  require.cache[require.resolve('../../src/services/rbac-sync.service.ts')] = { exports: {} }
  const sql = new DatabaseSync(file)
  context.after(() => sql.close())
  for (const model of synthetic.exports.Prisma.dmmf.datamodel.models.filter(model => ['User','Customer','Pi'].includes(model.name))) {
    const fields = model.fields.filter(field => field.kind !== 'object').map(field => {
      const type = ({Boolean:'BOOLEAN',Int:'INTEGER',Float:'REAL',DateTime:'DATETIME'})[field.type] || 'TEXT'
      const value = type === 'TEXT' ? "''" : type === 'DATETIME' ? 'CURRENT_TIMESTAMP' : '0'
      return '"' + (field.dbName || field.name) + '" ' + type + (field.isId ? ' PRIMARY KEY' : field.isRequired ? ' DEFAULT ' + value : '')
    })
    sql.exec('CREATE TABLE "' + model.dbName + '" (' + fields.join(',') + ')')
  }
  sql.exec('ALTER TABLE pis ADD COLUMN items_json TEXT')
  sql.exec('CREATE TABLE employee_reporting_lines(employee_id TEXT, wecom_manager_id TEXT, override_active BOOLEAN, override_manager_id TEXT)')
  for (const ddl of ['setup_rbac_menu.sql','setup_export_docs.sql']) sql.exec(fs.readFileSync(path.join(backend,'sql',ddl),'utf8'))
  for (const [id,role] of [['admin','ADMIN'],['lead','EXTERNAL_LEAD'],['direct','EXTERNAL_SALES'],['peer','EXTERNAL_SALES'],['support','EXTERNAL_SUPPORT'],['finance','FINANCE'],['audit','READONLY_AUDIT'],['internal','INTERNAL_SALES']]) {
    sql.prepare('INSERT INTO users(id,name,role,isActive) VALUES (?,?,?,1)').run(id,id,role)
  }
  sql.exec("INSERT INTO employee_reporting_lines VALUES('direct','lead',0,NULL)")
  const { emptyDoc } = require('../../../packages/oa/src/services/exportDocStore.ts')
  for (const owner of ['lead','direct','peer']) {
    sql.prepare("INSERT INTO customers(id,salesType,salesOwnerId,in_public_pool) VALUES (?,'EXTERNAL',?,0)").run(owner,owner)
    sql.prepare("INSERT INTO pis(id,piNo,customerId,salesType) VALUES (?,?,?,'EXTERNAL')").run(owner,owner,owner)
    for (const kind of ['CI','PL']) {
      const doc = {...emptyDoc(kind), id:owner+kind, customerId:owner}
      sql.prepare('INSERT INTO export_docs(id,customer_id,kind,created_by_id,payload) VALUES(?,?,?,?,?)')
        .run(doc.id,owner,kind,owner,JSON.stringify(doc))
    }
  }
  const { prisma } = require('../../src/config/database.ts')
  context.after(() => Promise.all(clients.map(client => client.$disconnect())))
  assert.equal(path.resolve((await prisma.$queryRawUnsafe('PRAGMA database_list'))[0].file), path.resolve(file))
  const express = require('express'), jwt = require('jsonwebtoken')
  const app = express()
  app.use(express.json())
  for (const [name, source] of [['rbac','rbac'],['pi','pi'],['export-docs','export-doc']]) {
    app.use('/api/v1/' + name, require(path.join(backend,'src/routes',source + '.routes.ts')).default)
  }
  app.use((err, req, res, next) => res.sendStatus(err.statusCode || 500))
  const server = await new Promise(resolve => { const instance = app.listen(0,'127.0.0.1',() => resolve(instance)) })
  context.after(() => new Promise(resolve => server.close(resolve)))
  const request = async (actor, route, status, body) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + route, {
      method: body ? 'PUT' : 'GET', headers: {authorization:'Bearer '+jwt.sign({id:actor},process.env.JWT_SECRET),'content-type':'application/json'},
      body: body ? JSON.stringify(body) : undefined,
    })
    assert.equal(response.status,status,actor + ' ' + route)
    if (response.ok) return (await response.json()).data
  }
  const pi = '/export/proforma-invoices', docs = '/export/export-docs'
  const set = menuPermissions => request('admin','/rbac/roles/sales_manager',200,{
    menuPermissions, actionPermissions:['view','approve'], canReviewDirectExports:true,
  })
  for (const actor of ['support','finance','audit']) {
    for (const resource of ['pi/peer','export-docs/peerCI','export-docs/peerPL']) await request(actor,'/'+resource,200)
  }
  await request('internal','/pi/peer',403)
  await request('direct','/pi/peer',404)
  await request('admin','/rbac/roles/finance',200,{menuPermissions:['/dashboard'],actionPermissions:['view']})
  await request('finance','/pi/peer',403)
  await request('finance','/export-docs/peerCI',403)
  await set([pi,docs])
  for (const [resource,suffix] of [['pi',''],['export-docs','CI'],['export-docs','PL']]) {
    await request('lead','/'+resource+'/lead'+suffix,200)
    await request('lead','/'+resource+'/direct'+suffix,200)
    await request('lead','/'+resource+'/peer'+suffix,404)
  }
  assert.deepEqual((await request('lead','/pi',200)).list.map(row => row.id).sort(), ['direct','lead'])
  assert.deepEqual((await request('lead','/export-docs',200)).map(row => row.id).sort(), ['directCI','directPL','leadCI','leadPL'])
  await request('lead','/pi/direct',403,{notes:'fixture'})
  await request('lead','/export-docs/directCI',403,{})
  await set([docs])
  await request('lead','/pi',403)
  await request('lead','/pi/direct',403)
  await request('lead','/export-docs/directCI',200)
  await set([pi])
  await request('lead','/pi/direct',200)
  await request('lead','/pi/peer',404)
  await request('lead','/export-docs',403)
  await request('lead','/export-docs/directCI',403)
  await request('lead','/export-docs/directPL',403)
  await set([pi,docs])
  sql.exec("UPDATE customers SET salesOwnerId='peer' WHERE id='direct'")
  for (const route of ['/pi/direct','/export-docs/directCI','/export-docs/directPL']) await request('lead',route,404)
})
