const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

function historicalGrades() {
  const reference = new DatabaseSync(':memory:');
  try {
    reference.exec('CREATE TABLE customers (id TEXT); CREATE TABLE opportunities (id TEXT)');
    reference.exec(fs.readFileSync(path.join(__dirname, '../prisma/migrations/batch1a_customer_grade_public_pool/migration.sql'), 'utf8'));
    return reference.prepare('SELECT grade, label, followupMinDays, followupMaxDays, reviewDays, maxRatioPct, downgradeRule FROM customer_grade_config ORDER BY grade')
      .all().map(row => ({ ...row }));
  } finally {
    reference.close();
  }
}

function fingerprint(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

test('新装 SQLite：A/B/C 与既有定义相符，PI 可保存重开，既有库原样保留', async context => {
  const dir = fs.mkdtempSync(path.join(process.platform === 'win32' ? 'F:/Codex/Temp' : tmpdir(), 'oa-fresh-crm-'));
  const file = path.join(dir, 'new.sqlite');
  process.env.HOLANG_OA_RUNTIME_DIR = dir;
  process.env.DATABASE_URL = 'file:' + file.replaceAll('\\', '/');
  process.env.NODE_ENV = 'test';
  const { initDatabase, applyCrmSchema } = require('./local-runtime-init.cjs');
  assert.deepEqual(initDatabase(file), { created: true });
  const upgraded = new DatabaseSync(file);
  try {
    for (const name of ['export_docs', 'rbac_menu_config']) {
      assert.ok(upgraded.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get('table', name));
    }
    upgraded.exec('BEGIN IMMEDIATE');
    applyCrmSchema(upgraded);
    assert.equal(upgraded.prepare('SELECT total_changes() AS n').get().n, 0);
    upgraded.exec('COMMIT');
  } finally {
    upgraded.close();
  }
  require('tsx/cjs');
  const { prisma } = require('../src/config/database.ts');
  try {
    const databases = await prisma.$queryRaw`PRAGMA database_list`;
    assert.equal(fs.realpathSync(databases.find(row => row.name === 'main').file), fs.realpathSync(file));
    const { listGradeConfig } = require('../src/repositories/customer-grade-config.repository.ts');
    const grades = await listGradeConfig();
    assert.deepEqual(grades.map(row => row.grade), ['A', 'B', 'C']);
    assert.deepEqual(grades, historicalGrades());
    assert.equal(await prisma.user.count(), 0);
    assert.equal(await prisma.pi.count(), 0);
    const actor = { userId: 'qa-fresh-rep', role: 'EXTERNAL_SALES', scope: 'EXTERNAL' };
    await prisma.user.create({ data: { id: actor.userId, name: 'QA Rep', role: actor.role } });
    const buyer = await prisma.customer.create({ data: { companyName: 'QA Buyer', salesType: 'EXTERNAL', salesOwnerId: actor.userId } });
    const invoice = await prisma.pi.create({ data: { piNo: 'QA-FRESH-001', customerId: buyer.id, salesType: 'EXTERNAL', currency: 'EUR', amount: 22.5 } });
    const { listPis, getPi, updatePi } = require('../src/services/pi.service.ts');
    assert.equal((await listPis({}, actor)).total, 1);
    assert.deepEqual((await getPi(invoice.id, actor)).items, []);
    const items = [{ name: 'QA line', qty: 2, unit: 'pcs', price: 11.25, amount: 22.5 }];
    await updatePi(invoice.id, { items }, actor);
    await prisma.$disconnect();
    assert.deepEqual((await getPi(invoice.id, actor)).items, items);
  } finally {
    await prisma.$disconnect();
  }
  const before = fingerprint(file);
  assert.deepEqual(initDatabase(file), { created: false });
  assert.equal(fingerprint(file), before);

  const existingFile = path.join(dir, 'existing.sqlite');
  const existing = new DatabaseSync(existingFile);
  try {
    existing.exec('CREATE TABLE pis(id TEXT PRIMARY KEY); INSERT INTO pis VALUES (\'qa-existing\')');
  } finally {
    existing.close();
  }
  const original = fingerprint(existingFile);
  assert.deepEqual(initDatabase(existingFile), { created: false });
  assert.equal(fingerprint(existingFile), original);
  context.diagnostic('隔离证据：' + dir);
});
