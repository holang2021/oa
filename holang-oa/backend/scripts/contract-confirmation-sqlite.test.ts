import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { ServiceContext } from '../src/services/types';

const { DatabaseSync } = createRequire(__filename)('node:sqlite');
const lead = (traceId: string): ServiceContext => ({ userId: 'qa-lead', role: 'INTERNAL_LEAD', scope: 'INTERNAL', traceId });
const proof: Record<string, unknown> = {};
let database: string;
let run: string;
let prisma: typeof import('../src/config/database').prisma;
let confirm: typeof import('../src/services/contract.service').confirmContract;

function snapshot(id: string) {
  const reader = new DatabaseSync(database, { readOnly: true });
  try {
    const contract = reader.prepare('SELECT id, status, signedAt, updatedAt FROM contracts WHERE id = ?').get(id);
    const audits = reader.prepare('SELECT userId, traceId, detail FROM audit_logs WHERE entity = ? AND entityId = ? AND action = ? AND result = ? ORDER BY rowid')
      .all('contracts', id, 'WRITE', 'SUCCESS');
    return { ...contract, confirmations: audits.map(row => ({
      user: row.userId, trace: row.traceId, op: JSON.parse(String(row.detail)).op,
    })) };
  } finally { reader.close(); }
}

describe.sequential('独立 SQLite 的合同确认与实际回滚', () => {
  beforeAll(async () => {
    const root = realpathSync(path.resolve(__dirname, '../../outputs/crm-login-flow-WKjYxQ'));
    run = realpathSync(process.env.OA_QA_DIR || '.');
    database = path.join(run, 'suite-0.sqlite');
    if (process.env.NODE_ENV !== 'test' || process.env.OA_QA_SUITE !== '0' || !process[Symbol.for('holang.qa.guard')] ||
        path.relative(root, path.dirname(run)) !== '' || !/^contract-sqlite-[a-z0-9]{6}$/i.test(path.basename(run)) ||
        process.env.DATABASE_URL !== 'file:' + database.replaceAll('\\', '/')) throw Error('必须使用专用隔离运行器');
    closeSync(openSync(database, 'wx'));
    const template = new DatabaseSync(path.join(root, 'browser.sqlite'), { readOnly: true });
    const target = new DatabaseSync(database);
    try {
      const ddl = template.prepare("SELECT sql FROM sqlite_schema WHERE type IN ('table','index') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, rowid").all();
      for (const row of ddl) target.exec(String(row.sql));
      for (const table of ['users', 'customers', 'quotes', 'contracts', 'audit_logs', 'orders']) {
        expect(target.prepare('SELECT count(*) AS n FROM ' + table).get()?.n).toBe(0);
      }
      target.exec(`
        CREATE TABLE qa_confirmation_fault (qaAuditFailure INTEGER NOT NULL UNIQUE);
        INSERT INTO qa_confirmation_fault VALUES (1);
        CREATE TRIGGER qa_fail_confirmation BEFORE INSERT ON audit_logs
        WHEN NEW.traceId = 'qa-audit-fail' AND NEW.entity = 'contracts' AND NEW.entityId = 'qa-rollback'
          AND EXISTS (SELECT 1 FROM contracts WHERE id = NEW.entityId AND status = 'CONFIRMED' AND signedAt IS NOT NULL)
        BEGIN INSERT INTO qa_confirmation_fault VALUES (1); END;
      `);
    } finally { target.close(); template.close(); }
    prisma = (await import('../src/config/database')).prisma;
    const files = await prisma.$queryRaw<{ name: string; file: string }[]>`PRAGMA database_list`;
    expect(path.relative(realpathSync(database), realpathSync(files.find(file => file.name === 'main')!.file))).toBe('');
    confirm = (await import('../src/services/contract.service')).confirmContract;
    await prisma.user.create({ data: { id: 'qa-lead', name: '模拟主管', role: 'INTERNAL_LEAD' } });
    await prisma.customer.create({ data: { id: 'qa-customer', companyName: '模拟客户', salesType: 'INTERNAL' } });
    await prisma.quote.create({ data: { id: 'qa-quote', quoteNumber: 'QA-QUOTE', status: 'ACCEPTED', salesType: 'INTERNAL', customerId: 'qa-customer' } });
    for (const id of ['qa-repeat', 'qa-rollback', 'qa-overlap']) {
      await prisma.contract.create({ data: { id, contractNumber: id, customerId: 'qa-customer', quoteRef: 'qa-quote',
        status: 'DRAFT', signedAt: null, salesType: 'INTERNAL', createdById: 'qa-lead' } });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$disconnect();
    writeFileSync(path.join(run, 'readback.json'), JSON.stringify(proof, null, 2), { flag: 'wx' });
  });

  it('按 ID 回读首次签署，与重复调用后的签署时间及唯一审计一致', async () => {
    const id = 'qa-repeat';
    expect(snapshot(id)).toMatchObject({ status: 'DRAFT', signedAt: null, confirmations: [] });
    const first = await confirm(id, lead('qa-first'));
    const beforeRetry = snapshot(id);
    const repeat = await confirm(id, lead('qa-repeat-call'));
    const afterRetry = snapshot(id);
    proof.repeat = { beforeRetry, afterRetry };
    expect(first.id).toBe(id);
    expect(first.signedAt).toBeInstanceOf(Date);
    expect(beforeRetry.confirmations).toHaveLength(1);
    expect(beforeRetry).toMatchObject({ id, status: 'CONFIRMED', signedAt: first.signedAt!.getTime(),
      confirmations: [{ user: 'qa-lead', trace: 'qa-first', op: 'confirm' }] });
    expect(repeat.signedAt).toEqual(first.signedAt);
    expect(afterRetry).toEqual(beforeRetry);
  });

  it('更新后真实审计写入失败：状态、签署时间、修改时间回滚；恢复后仅一次成功审计', async () => {
    const id = 'qa-rollback';
    const before = snapshot(id);
    expect(before).toMatchObject({ status: 'DRAFT', signedAt: null, confirmations: [] });
    const fault = await confirm(id, lead('qa-audit-fail')).then(() => null, err => err);
    const afterFailure = snapshot(id);
    const targetedFault = fault?.code === 'P2002' && String(fault.meta?.target).includes('qaAuditFailure');
    proof.rollback = { before, afterFailure, targetedFault, errorCode: fault?.code ?? null };
    expect(targetedFault).toBe(true);
    expect(afterFailure).toEqual(before);
    const restored = await confirm(id, lead('qa-recovered'));
    const afterRecovery = snapshot(id);
    proof.afterRecovery = afterRecovery;
    expect(afterRecovery.confirmations).toHaveLength(1);
    expect(afterRecovery).toMatchObject({ id, status: 'CONFIRMED', signedAt: restored.signedAt!.getTime(),
      confirmations: [{ user: 'qa-lead', trace: 'qa-recovered', op: 'confirm' }] });
  });

  it('同时发起两次确认：两方返回同一签署时间，数据库只留一条确认审计', async () => {
    const id = 'qa-overlap';
    const traces = ['qa-overlap-a', 'qa-overlap-b'];
    const results = await Promise.all(traces.map(trace => confirm(id, lead(trace))));
    const final = snapshot(id);
    proof.overlap = final;
    expect(results.map(result => result.id)).toEqual([id, id]);
    expect(results[0].signedAt).toBeInstanceOf(Date);
    expect(results[1].signedAt).toEqual(results[0].signedAt);
    expect(final).toMatchObject({ status: 'CONFIRMED', signedAt: results[0].signedAt!.getTime() });
    expect(final.confirmations).toHaveLength(1);
    expect(traces).toContain(final.confirmations[0].trace);
    expect(final.confirmations[0].op).toBe('confirm');
  });

  it('确认不会生成订单或订单业绩确认记录', async () => {
    const counts = { contracts: await prisma.contract.count(), orders: await prisma.order.count(),
      performanceConfirmations: await prisma.auditLog.count({ where: { entity: 'order_confirmation' } }) };
    proof.counts = counts;
    expect(counts).toEqual({ contracts: 3, orders: 0, performanceConfirmations: 0 });
  });
});
