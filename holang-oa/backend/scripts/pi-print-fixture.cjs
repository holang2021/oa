const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { DatabaseSync } = require('node:sqlite')

async function createPiPrintFixture(context, prefix) {
  const front = path.resolve(__dirname, '../../packages/oa')
  const dir = fs.mkdtempSync(path.join(process.platform === 'win32' ? 'F:/Codex/Temp' : require('node:os').tmpdir(), prefix))
  const file = path.join(dir, 'fixture.sqlite')
  process.env.DATABASE_URL = 'file:' + file.replaceAll('\\', '/')
  process.env.NODE_ENV = 'test'
  const schema = path.join(dir, 'schema.prisma')
  fs.copyFileSync(path.resolve(__dirname, '../prisma/schema.prisma'), schema)
  const cli = path.join(path.dirname(require.resolve('prisma/package.json')), 'build/index.js')
  const ddl = execFileSync(process.execPath, [cli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, CHECKPOINT_DISABLE: '1' } })
  const fixture = new DatabaseSync(file)
  try { fixture.exec(ddl); fixture.exec('ALTER TABLE pis ADD COLUMN items_json TEXT') } finally { fixture.close() }
  require('tsx/cjs')
  const { prisma } = require('../src/config/database')
  context.after(() => prisma.$disconnect())
  const databases = await prisma.$queryRaw`PRAGMA database_list`
  assert.equal(path.resolve(databases.find(row => row.name === 'main').file), path.resolve(file))
  const actor = { id: 'qa-rep', role: 'EXTERNAL_SALES', salesType: 'EXTERNAL' }
  for (const id of [actor.id, 'qa-peer']) await prisma.user.create({ data: { id, name: id, role: actor.role } })
  const buyer = await prisma.customer.create({ data: { id: 'qa-buyer', companyName: 'QA Buyer & Co', salesType: 'EXTERNAL', salesOwnerId: actor.id } })
  const items = [
    { name: 'QA-ALPHA <A>', qty: 2, unit: 'pcs', price: 11.25, amount: 22.50 },
    { name: 'QA-BETA', qty: 5, unit: 'pcs', price: 19.75, amount: 98.75 },
  ]
  const id = 'qa-pi'
  await prisma.pi.create({ data: { id, piNo: 'PI-QA-204', customerId: buyer.id, salesType: 'EXTERNAL',
    issuedAt: new Date('2026-12-03T00:00:00Z'), currency: 'EUR', amount: 121.25, notes: '付款条款: QA terms\n交货条款: FOB\n交货期: 30 DAYS' } })
  await prisma.$executeRaw`UPDATE pis SET items_json=${JSON.stringify(items)} WHERE id=${id}`
  return { front, dir, file, prisma, actor, buyer, id }
}

module.exports = { createPiPrintFixture }
