import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { getSalesRanking } from '../controllers/dashboard.controller';
import type { AuthRequest } from '../middleware/auth';
import { deriveSalesType, type Role } from '../constants/roles';

const db = vi.hoisted(() => ({ events: vi.fn(), users: vi.fn() }));
vi.mock('../config/database', () => ({ prisma: { auditLog: { findMany: db.events }, user: { findMany: db.users } } }));

async function read(role: Role, period = 'month') {
  const request: Pick<AuthRequest, 'user' | 'query'> = { user: { id: 'owner', name: '模拟销售', role, salesType: deriveSalesType(role) }, query: { period } };
  const json = vi.fn(), next = vi.fn();
  await getSalesRanking(request as AuthRequest, { json } as unknown as Response, next);
  expect(next).not.toHaveBeenCalled();
  return json.mock.calls[0][0].data;
}

describe('工作台排行只统计范围内的确认快照', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T16:00:00.000Z'));
    db.events.mockResolvedValue([]);
    db.users.mockResolvedValue([]);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('北京时间零点进入新月份；内销销售按本人及销售域读取', async () => {
    const data = await read('INTERNAL_SALES');
    expect(data).toMatchObject({ basis: 'CONFIRMED_ORDER_NET', coverage: 'RECORDED_CONFIRMATIONS_ONLY', period: 'month', groups: [], pendingReview: 0 });
    expect(db.events.mock.calls[0][0].where).toEqual({
      entity: 'order_confirmation', result: 'SUCCESS', action: 'WRITE', salesType: 'INTERNAL',
      createdAt: { gte: new Date('2026-11-30T16:00:00.000Z'), lt: new Date('2026-12-31T16:00:00.000Z') },
      detail: { contains: '"salesOwnerId":"owner"' },
    });
    expect(db.users).not.toHaveBeenCalled();
  });

  it.each([['INTERNAL_LEAD', 'INTERNAL'], ['EXTERNAL_LEAD', 'EXTERNAL']] as const)('%s 只读取本域确认记录', async (role, domain) => {
    await read(role);
    const where = db.events.mock.calls[0][0].where;
    expect(where.salesType).toBe(domain);
    expect(where).not.toHaveProperty('detail');
  });

  it('没有销售域不读取业绩或人员', async () => {
    expect(await read('MARKETING')).toMatchObject({ groups: [], pendingReview: 0 });
    expect(db.events).not.toHaveBeenCalled();
    expect(db.users).not.toHaveBeenCalled();
  });

  it.each(['AFTER_SALES', 'INTERNAL_SUPPORT', 'EXTERNAL_SUPPORT'] as const)('%s 的业务协作范围不直接当作团队业绩授权', async role => {
    await read(role);
    expect(db.events.mock.calls[0][0].where.detail).toEqual({ contains: '"salesOwnerId":"owner"' });
  });

  it.each([['week', '2026-11-23T16:00:00.000Z'], ['quarter', '2026-08-31T16:00:00.000Z']])('%s 沿用滚动窗口', async (period, start) => {
    const data = await read('ADMIN', period);
    expect(data).toMatchObject({ period, start: new Date(start), end: new Date('2026-11-30T16:00:00.000Z') });
    expect(db.events.mock.calls[0][0].where.createdAt).toEqual({ gte: data.start, lt: data.end });
  });

  it('滚动三个月跨闰年二月底不溢出到三月', async () => {
    vi.setSystemTime(new Date('2024-05-31T04:00:00.000Z'));
    expect((await read('ADMIN', 'quarter')).start).toEqual(new Date('2024-02-29T04:00:00.000Z'));
  });

  it('损坏的快照不让整个排行失败，也不产生零元排名', async () => {
    db.events.mockResolvedValue([{ detail: 'not-json' }, { detail: '{"salesOwnerId":"owner","netAmount":5,"currency":"XXX"}' }]);
    expect(await read('ADMIN')).toMatchObject({ groups: [], pendingReview: 2 });
    expect(db.users).not.toHaveBeenCalled();
  });
});
