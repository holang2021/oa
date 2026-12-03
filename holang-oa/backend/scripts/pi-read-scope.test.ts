import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ServiceContext } from '../src/services/types';

const salesperson: ServiceContext = { userId: 'rep', role: 'EXTERNAL_SALES', scope: 'EXTERNAL' };
const supervisor: ServiceContext = { userId: 'lead', role: 'EXTERNAL_LEAD', scope: 'EXTERNAL' };
let db: typeof import('../src/config/database').prisma;
let reads: typeof import('../src/services/pi.service');
const cases = [
  ['own', 'rep', 'rep'], ['legacy', 'rep', null], ['lead-owned', 'lead', null],
  ['owner-only', null, 'rep'], ['peer-owned', 'peer', null], ['indirect', 'junior', null],
  ['transferred', 'moved', null], ['inactive', 'former', null], ['unassigned', null, null],
  ['conflict', 'lead', 'rep'], ['orphan-owner', null, 'missing'], ['pool', 'rep', 'rep'],
  ['internal-pi', 'rep', null], ['internal-customer', 'rep', null], ['unknown-domain', 'rep', null],
] as const;

describe('PI 读取范围（新建空 SQLite，仅合成单据）', () => {
  before(async () => {
    const dir = mkdtempSync(path.join(process.platform === 'win32' ? 'F:/Codex/Temp' : tmpdir(), 'pi-read-'));
    const file = path.join(dir, 'synthetic.sqlite');
    process.env.DATABASE_URL = 'file:' + file.replaceAll('\\', '/');
    process.env.NODE_ENV = 'test';
    const schema = path.join(dir, 'schema.prisma');
    copyFileSync(path.resolve(__dirname, '../prisma/schema.prisma'), schema);
    const cli = path.join(path.dirname(require.resolve('prisma/package.json')), 'build/index.js');
    const ddl = execFileSync(process.execPath, [cli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, CHECKPOINT_DISABLE: '1' } });
    const fixture = new DatabaseSync(file);
    try {
      fixture.exec(ddl);
      fixture.exec('ALTER TABLE pis ADD COLUMN items_json TEXT');
    } finally { fixture.close(); }
    db = require('../src/config/database').prisma;
    const databases = await db.$queryRaw<{ name: string; file: string }[]>`PRAGMA database_list`;
    assert.equal(path.resolve(databases.find(row => row.name === 'main')!.file), path.resolve(file));
    reads = require('../src/services/pi.service');
    for (const id of ['rep', 'lead', 'peer', 'junior', 'moved', 'former', 'office']) {
      await db.user.create({ data: { id, name: id, department: 'fixture', isActive: id !== 'former' } });
    }
    for (const [employee, manager, override] of [['rep', 'peer', 'lead'], ['junior', 'rep', null], ['moved', 'lead', 'peer'], ['former', 'lead', null]]) {
      await db.$executeRaw`INSERT INTO employee_reporting_lines (employee_id,wecom_manager_id,override_active,override_manager_id)
        VALUES (${employee},${manager},${override !== null},${override})`;
    }
    for (const [id, salesOwnerId, ownerId] of cases) {
      await db.customer.create({ data: { id, companyName: id, salesType: id === 'internal-customer' ? 'INTERNAL' : 'EXTERNAL',
        salesOwnerId, ownerId, inPublicPool: id === 'pool' } });
      await db.pi.create({ data: { id, piNo: 'fixture-' + id, customerId: id, createdById: 'peer', quoteRef: 'fixture-ref',
        salesType: id === 'internal-pi' ? 'INTERNAL' : id === 'unknown-domain' ? null : 'EXTERNAL' } });
      await db.$executeRaw`UPDATE pis SET items_json=${JSON.stringify([{ name: id }])} WHERE id=${id}`;
    }
  });
  after(async () => { await db?.$disconnect(); });

  async function visible(ctx: ServiceContext, ids: string[]) {
    const page = await reads.listPis({ search: 'fixture-', status: 'DRAFT', take: 99 }, ctx);
    assert.equal(page.total, ids.length);
    assert.deepEqual(page.list.map(row => row.id).sort(), [...ids].sort());
    for (const [id] of cases) {
      if (ids.includes(id)) assert.deepEqual((await reads.getPi(id, ctx)).items, [{ name: id }]);
      else await assert.rejects(reads.getPi(id, ctx), { statusCode: 404, message: 'PI 不存在' });
    }
  }

  it('销售仅有本人客户；建单人与单据归属无关', () => visible(salesperson, ['own', 'legacy']));
  it('主管只含本人和有效直属，OA 覆盖优先', () => visible(supervisor, ['own', 'legacy', 'lead-owned', 'owner-only']));
  for (const role of ['EXTERNAL_SUPPORT', 'ADMIN', 'FINANCE', 'READONLY_AUDIT', 'AFTER_SALES']) {
    it(role + ' 仅保留清楚归属的外销范围', () => visible({ userId: 'office', role, scope: role === 'EXTERNAL_SUPPORT' ? 'EXTERNAL' : 'ALL' },
      ['own', 'legacy', 'lead-owned', 'owner-only', 'peer-owned', 'indirect', 'transferred']));
  }
  it('筛选、翻页不扩大总数；范围外详情与不存在一致', async () => {
    const page = await reads.listPis({ quoteRef: 'fixture-ref', take: 1, skip: 1 }, salesperson);
    assert.equal(page.total, 2);
    assert.equal(page.list.length, 1);
    assert.deepEqual(await reads.listPis({ customerId: 'peer-owned' }, salesperson), { list: [], total: 0 });
    await assert.rejects(reads.getPi('no-such-pi', salesperson), { statusCode: 404, message: 'PI 不存在' });
  });
  it('内销、无销售域、未知角色或身份与范围不一致均拒绝', async () => {
    for (const ctx of [
      { userId: 'rep', role: 'INTERNAL_SALES', scope: 'INTERNAL' }, { userId: 'office', role: 'MARKETING', scope: 'NONE' },
      { userId: 'rep', role: 'UNKNOWN', scope: 'ALL' }, { ...salesperson, scope: 'ALL' }, { ...supervisor, userId: '' },
    ] as ServiceContext[]) {
      await assert.rejects(reads.listPis({}, ctx), { statusCode: 403 });
      await assert.rejects(reads.getPi('own', ctx), { statusCode: 403 });
    }
  });
});
