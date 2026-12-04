const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { DatabaseSync } = require('node:sqlite')

test('CI/PL: scoped HTTP CRUD in isolated SQLite', async context => {
  const dir = fs.mkdtempSync('F:/Codex/Temp/ci-pl-scope-')
  const file = path.join(dir, 'synthetic.sqlite')
  const generated = path.dirname(require.resolve('.prisma/client/index.js'))
  const source = fs.readFileSync(path.join(generated, 'index.js'), 'utf8')
  const paths = /"relativeEnvPaths":\s*\{[^{}]*\}/g
  assert.equal(source.match(paths)?.length, 1)
  fs.copyFileSync(path.join(generated, 'schema.prisma'), path.join(dir, 'schema.prisma'))
  const synthetic = new Module(path.join(dir, 'client.cjs'), module)
  synthetic.filename = synthetic.id
  synthetic.paths = module.paths
  process.env.DATABASE_URL = 'file:' + file.replaceAll('\\', '/')
  process.env.PRISMA_QUERY_ENGINE_LIBRARY = path.join(generated, 'query_engine-windows.dll.node')
  process.env.TSX_DISABLE_CACHE = '1'
  synthetic._compile(source.replace(paths, '"relativeEnvPaths":{"rootEnvPath":null,"schemaEnvPath":null}'), synthetic.filename)
  require.cache[require.resolve('@prisma/client')] = synthetic
  require('tsx/cjs')
  const fixture = new DatabaseSync(file)
  const ddl = fs.readFileSync(path.resolve(__dirname, '../sql/setup_export_docs.sql'), 'utf8')
  fixture.exec(`CREATE TABLE customers(id TEXT PRIMARY KEY, salesType TEXT, salesOwnerId TEXT, owner_id TEXT, in_public_pool BOOLEAN);
    CREATE TABLE users(id TEXT PRIMARY KEY, isActive BOOLEAN);
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY,userId TEXT,action TEXT,entity TEXT,entityId TEXT,salesType TEXT,
      result TEXT,detail TEXT,traceId TEXT,createdAt DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE pis(id TEXT PRIMARY KEY, piNo TEXT, salesType TEXT, customerId TEXT);
    CREATE TABLE employee_reporting_lines(employee_id TEXT,wecom_manager_id TEXT,override_active BOOLEAN,override_manager_id TEXT);
    INSERT INTO users VALUES ('rep',1),('peer',1),('lead',1),('former',0);
    INSERT INTO employee_reporting_lines VALUES ('rep','lead',0,NULL);
    INSERT INTO customers VALUES ('own','EXTERNAL','rep','rep',0),('other','EXTERNAL','peer',NULL,0),
    ('internal','INTERNAL','rep',NULL,0),('pool','EXTERNAL','rep',NULL,1),('conflict','EXTERNAL','rep','peer',0),
    ('unassigned','EXTERNAL',NULL,NULL,0),('legacy','EXTERNAL',NULL,'rep',0),('inactive','EXTERNAL','former',NULL,0);
    INSERT INTO pis VALUES ('pi1','PI-1','EXTERNAL','own'),('pi2','PI-2','EXTERNAL','other');`)
  fixture.exec(ddl)
  fixture.exec(ddl)
  context.after(() => fixture.close())
  const actors = { rep: ['EXTERNAL_SALES','EXTERNAL'], peer: ['EXTERNAL_SALES','EXTERNAL'],
    lead: ['EXTERNAL_LEAD','EXTERNAL'], support: ['EXTERNAL_SUPPORT','EXTERNAL'], finance: ['FINANCE','ALL'],
    admin: ['ADMIN','ALL'], internal: ['INTERNAL_SALES','INTERNAL'] }
  require.cache[require.resolve('../src/middleware/auth.ts')] = { exports: { authenticate(req, res, next) {
    const id = req.get('X-Fixture-Actor')
    if (!actors[id]) return res.sendStatus(401)
    const [role, salesType] = actors[id]
    req.user = { id, role, salesType }
    next()
  } } }
  const { prisma } = require('../src/config/database.ts')
  context.after(() => prisma.$disconnect())
  assert.equal(path.resolve((await prisma.$queryRaw`PRAGMA database_list`)[0].file), path.resolve(file))
  const { emptyDoc } = require('../../packages/oa/src/services/exportDocStore.ts')
  const express = require('express')
  const app = express()
  app.use(express.json(), require('../src/routes/export-doc.routes.ts').default)
  app.use((err, req, res, next) => res.status(err.statusCode || (err.name === 'ZodError' ? 400 : 500)).end())
  const server = await new Promise(resolve => { const instance = app.listen(0,'127.0.0.1', () => resolve(instance)) })
  context.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const request = async (actor, method, suffix, expected, body) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/' + suffix, { method,
      headers: { 'X-Fixture-Actor': actor, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    assert.equal(response.status, expected, [actor,method,suffix].join(' '))
    if (response.ok) return (await response.json()).data
  }
  for (const kind of ['CI','PL']) await context.test(kind, async () => {
    const draft = { ...emptyDoc(kind), customerId: 'own', sourcePiId: 'pi1', buyerName: 'fixture buyer' }
    const id = draft.id
    for (const customerId of ['other','internal','pool','conflict','unassigned','legacy','inactive'])
      await request('rep','POST','',404,{ ...draft, customerId, sourcePiId: '' })
    await request('rep','POST','',404,{ ...draft, sourcePiId: 'pi2' })
    await request('rep','POST','',400,{ ...draft, createdById: 'peer' })
    const saved = await request('rep','POST','',201,draft)
    assert.match(saved.code, new RegExp('^' + kind + '-'))
    assert.equal(saved.sourcePiNo, 'PI-1')
    assert.deepEqual(await request('rep','GET',id,200), saved)
    await request('rep','POST','',409,draft)
    for (const actor of ['rep','lead','support','finance','admin'])
      assert.deepEqual(await request(actor,'GET','',200), [saved])
    assert.deepEqual(await request('peer','GET','',200), [])
    await request('internal','GET','',403)
    await request('peer','GET',id,404)
    await request('peer','PUT',id,404,saved)
    await request('finance','PUT',id,403,saved)
    await request('support','POST','',403,draft)
    await request('rep','PUT',id,400,{ ...saved, customerId: 'other' })
    await request('rep','PUT',id,404,{ ...saved, sourcePiId: 'pi2' })
    const revised = await request('lead','PUT',id,200,{ ...saved, remarks: 'revised' })
    assert.equal(revised.revision, 2)
    await request('rep','PUT',id,409,saved)
    const issued = await request('rep','PUT',id,200,{ ...revised, status: 'ISSUED' })
    await request('rep','PUT',id,409,{ ...issued, status: 'DRAFT' })
    fixture.exec("UPDATE customers SET salesOwnerId='peer',owner_id=NULL WHERE id='own'")
    await request('rep','GET',id,404)
    assert.deepEqual(await request('lead','GET','',200), [])
    assert.deepEqual(await request('peer','GET',id,200), issued)
    await request('peer','DELETE',id,403)
    fixture.exec("UPDATE customers SET in_public_pool=1 WHERE id='own'")
    await request('admin','DELETE',id,404)
    fixture.exec("UPDATE customers SET in_public_pool=0 WHERE id='own'")
    await request('admin','DELETE',id,200)
    await request('admin','GET',id,404)
    assert.equal(fixture.prepare('SELECT count(*) AS n FROM audit_logs WHERE entityId=?').get(id).n, 4)
    fixture.exec("UPDATE customers SET salesOwnerId='rep',owner_id='rep' WHERE id='own'")
  })
})
