import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmContract } from '../services/contract.service';
import { createAuditLog } from '../repositories/audit-log.repository';
import type { ServiceContext } from '../services/types';

const db = vi.hoisted(() => ({
  find: vi.fn(), change: vi.fn(), read: vi.fn(), audit: vi.fn(), defaultAudit: vi.fn(), transaction: vi.fn(),
}));
vi.mock('../config/database', () => ({
  prisma: { contract: { findUnique: db.find }, auditLog: { create: db.defaultAudit }, $transaction: db.transaction },
}));

const lead: ServiceContext = { userId: 'lead', scope: 'INTERNAL', role: 'INTERNAL_LEAD', traceId: 'test-confirm' };
const at = new Date('2026-01-10T02:00:00Z');
const draft = { id: 'fixture', status: 'DRAFT', salesType: 'INTERNAL', signedAt: null, expiresAt: null };
const signed = { ...draft, status: 'CONFIRMED', signedAt: at };

describe('合同确认状态、签署时间与审计', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(at);
    db.transaction.mockImplementation(work => work({
      contract: { updateMany: db.change, findUniqueOrThrow: db.read },
      auditLog: { create: db.audit },
    }));
    db.find.mockResolvedValue(draft);
    db.change.mockResolvedValue({ count: 1 });
    db.read.mockResolvedValue(signed);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('有效草稿在同一事务条件更新并记确认审计，重复确认沿用首次签署时间', async () => {
    db.find.mockResolvedValueOnce({ ...draft, expiresAt: new Date(at.getTime() + 60000) });
    await expect(confirmContract(draft.id, lead)).resolves.toEqual(signed);
    expect(db.change).toHaveBeenCalledWith({
      where: { id: draft.id, salesType: 'INTERNAL', status: 'DRAFT', signedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
      data: { status: 'CONFIRMED', signedAt: at },
    });
    expect(db.audit).toHaveBeenCalledWith({ data: {
      userId: lead.userId, action: 'WRITE', entity: 'contracts', entityId: draft.id, salesType: 'INTERNAL',
      result: 'SUCCESS', detail: JSON.stringify({ op: 'confirm' }), traceId: lead.traceId,
    } });
    vi.setSystemTime(new Date(at.getTime() + 10000));
    db.find.mockResolvedValue(signed);
    await expect(confirmContract(draft.id, lead)).resolves.toEqual(signed);
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.change).toHaveBeenCalledTimes(1);
    expect(db.audit).toHaveBeenCalledTimes(1);
    expect(db.defaultAudit).not.toHaveBeenCalled();
  });

  it.each([
    ['已过期', { status: 'EXPIRED' }], ['已终止', { status: 'TERMINATED' }],
    ['历史生效', { status: 'ACTIVE' }], ['未知状态', { status: 'UNKNOWN' }],
    ['刚到失效时刻', { expiresAt: at }], ['超过失效时刻', { expiresAt: new Date(at.getTime() - 1) }],
    ['草稿已有签署时间', { signedAt: at }],
  ] as const)('%s：原记录不变，不记成功审计', async (_label, fields) => {
    db.find.mockResolvedValue({ ...draft, ...fields });
    await expect(confirmContract(draft.id, lead)).rejects.toMatchObject({ statusCode: 409 });
    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.audit).not.toHaveBeenCalled();
  });

  it('两次都读到草稿，仅条件更新成功的一次登记确认', async () => {
    db.find.mockResolvedValueOnce(draft).mockResolvedValueOnce(draft).mockResolvedValue(signed);
    db.change.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const results = await Promise.all([confirmContract(draft.id, lead), confirmContract(draft.id, lead)]);
    expect(results).toEqual([signed, signed]);
    expect(db.change).toHaveBeenCalledTimes(2);
    expect(db.audit).toHaveBeenCalledTimes(1);
    expect(db.read).toHaveBeenCalledTimes(1);
  });

  it('等待写入时合同已终止，不重试写入、不报确认成功', async () => {
    db.find.mockResolvedValueOnce(draft).mockResolvedValueOnce({ ...draft, status: 'TERMINATED' });
    db.change.mockResolvedValue({ count: 0 });
    await expect(confirmContract(draft.id, lead)).rejects.toMatchObject({ statusCode: 409 });
    expect(db.change).toHaveBeenCalledTimes(1);
    expect(db.audit).not.toHaveBeenCalled();
  });

  it('事务内审计失败，确认不能返回成功', async () => {
    db.audit.mockRejectedValue(new Error('模拟审计不可用'));
    await expect(confirmContract(draft.id, lead)).rejects.toThrow('模拟审计不可用');
    expect(db.read).not.toHaveBeenCalled();
  });

  it('其他调用方未传事务时仍走原审计写入路径', async () => {
    await createAuditLog({ action: 'READONLY' });
    expect(db.defaultAudit).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.audit).not.toHaveBeenCalled();
  });
});
