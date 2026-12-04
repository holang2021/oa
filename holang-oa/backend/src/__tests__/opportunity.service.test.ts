import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../config/database';
import * as oppService from '../services/opportunity.service';
import { AppError } from '../middleware/errorHandler';
import type { ServiceContext } from '../services/types';

const MARK = '批次1A_OPP_UT';

function ctx(scope: 'INTERNAL' | 'EXTERNAL' | 'ALL', userId = 'ut-user-opp'): ServiceContext {
  return { userId, scope, role: scope === 'ALL' ? 'ADMIN' : scope === 'INTERNAL' ? 'INTERNAL_SALES' : 'EXTERNAL_SALES', traceId: 'ut-trace' };
}

let internalCustId = '';
let externalCustId = '';
let colleagueId = '';
let productAId = '';
let productBId = '';

beforeAll(async () => {
  const seller = await prisma.user.upsert({
    where: { id: 'ut-user-opp' },
    update: { department: MARK },
    create: { id: 'ut-user-opp', name: 'UT Opp User', role: 'INTERNAL_SALES', department: MARK },
  });
  const colleague = await prisma.user.create({ data: { name: 'UT Opp Colleague', role: 'INTERNAL_SALES', department: MARK } });
  colleagueId = colleague.id;
  const a = await prisma.customer.create({ data: { companyName: `${MARK}_内销客户`, salesType: 'INTERNAL', salesOwnerId: seller.id, status: 'POTENTIAL' } });
  const b = await prisma.customer.create({ data: { companyName: `${MARK}_外销客户`, salesType: 'EXTERNAL', status: 'POTENTIAL' } });
  const productA = await prisma.product.create({ data: { name: `${MARK}_产品A`, model: 'A-100', unitPrice: 10000 } });
  const productB = await prisma.product.create({ data: { name: `${MARK}_产品B`, model: 'B-200', unitPrice: 20000 } });
  internalCustId = a.id;
  externalCustId = b.id;
  productAId = productA.id;
  productBId = productB.id;
});

afterAll(async () => {
  await prisma.opportunityProductIntent.deleteMany({ where: { productId: { in: [productAId, productBId].filter(Boolean) } } });
  await prisma.opportunity.deleteMany({ where: { name: { contains: MARK } } });
  await prisma.product.deleteMany({ where: { name: { contains: MARK } } });
  await prisma.customer.deleteMany({ where: { companyName: { contains: MARK } } });
  if (colleagueId) await prisma.user.delete({ where: { id: colleagueId } });
  await prisma.$disconnect();
});

describe('D3 单元：商机新建 + 服务端域强制', () => {
  it('内销销售在 INTERNAL 客户下建商机 => 成功，salesType=INTERNAL', async () => {
    const opp = await oppService.createOpportunity(
      {
        name: `${MARK}_内销商机`,
        customerId: internalCustId,
        expectedAmount: 100,
        description: '客户需要稳定的现场供气方案',
        competitorInfo: '竞品A，客户仍在比价',
      },
      ctx('INTERNAL')
    );
    expect(opp.salesType).toBe('INTERNAL');
    expect(opp.winProbability).toBe(10); // INITIAL_CONTACT
    expect(opp.description).toBe('客户需要稳定的现场供气方案');
    expect(opp.competitorInfo).toBe('竞品A，客户仍在比价');
  });

  it('新建商机可保存多个意向产品', async () => {
    const opp = await oppService.createOpportunity(
      {
        name: `${MARK}_意向产品商机`,
        customerId: internalCustId,
        expectedAmount: 200,
        productIntentIds: [productAId, productBId],
      },
      ctx('INTERNAL')
    );
    expect(opp.productIntents.map((item: any) => item.productId)).toEqual([productAId, productBId]);
  });

  it('编辑同一商机：省略竞品和产品保留原值，显式清空后不再读出旧值', async () => {
    const seller = ctx('INTERNAL');
    const created = await oppService.createOpportunity({
      name: `${MARK}_编辑回读`, customerId: internalCustId, expectedAmount: 200,
      competitorInfo: '模拟竞品甲', productIntentIds: [productAId, productBId],
    }, seller);
    await oppService.updateOpportunity(created.id, { stage: 'QUOTING' }, seller);
    const retained = await oppService.getOpportunity(created.id, seller);
    expect(retained).toMatchObject({ id: created.id, stage: 'QUOTING', competitorInfo: '模拟竞品甲' });
    expect(retained.productIntents.map(item => item.productId)).toEqual([productAId, productBId]);

    await oppService.updateOpportunity(created.id, { competitorInfo: '', productIntentIds: [] }, seller);
    const cleared = await oppService.getOpportunity(created.id, seller);
    expect(cleared).toMatchObject({ id: created.id, stage: 'QUOTING', competitorInfo: '', productId: null });
    expect(cleared.productIntents).toEqual([]);
  });

  it('同部门销售不能在他人负责的内销客户下建商机', async () => {
    const input = { name: `${MARK}_同部门他人客户`, customerId: internalCustId, expectedAmount: 100 };
    await expect(oppService.createOpportunity(input, ctx('INTERNAL', colleagueId))).rejects.toMatchObject({ statusCode: 403 });
    expect(await prisma.opportunity.count({ where: { name: input.name, customerId: internalCustId } })).toBe(0);
  });

  it('内销销售在外销客户下建商机 => 403 越权', async () => {
    let err: unknown;
    try {
      await oppService.createOpportunity({ name: `${MARK}_越权`, customerId: externalCustId, expectedAmount: 100 }, ctx('INTERNAL'));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(403);
  });

  it('客户 POTENTIAL 建商机后推进为 INTERESTED', async () => {
    const seller = ctx('INTERNAL');
    const customer = await prisma.customer.create({ data: {
      companyName: `${MARK}_状态推进`, salesType: 'INTERNAL', salesOwnerId: seller.userId, status: 'POTENTIAL',
    } });
    await oppService.createOpportunity({ name: `${MARK}_状态推进商机`, customerId: customer.id }, seller);
    const cust = await prisma.customer.findUnique({ where: { id: customer.id } });
    expect(cust?.status).toBe('INTERESTED');
  });
});

describe('D3 单元：商机列表/详情域过滤', () => {
  it('CR-04：销售默认列表和我的商机均按本人归属，认领后可分页、退回后不可见', async () => {
    const seller = ctx('INTERNAL');
    const colleague = ctx('INTERNAL', colleagueId);
    const prefix = `${MARK}_我的页签`;
    const base = { customerId: internalCustId, salesType: 'INTERNAL' };
    const pooled = await prisma.opportunity.create({ data: { ...base, name: prefix + '_待认领', inPublicPool: true } });
    const legacy = await prisma.opportunity.create({ data: { ...base, name: prefix + '_存量', salesOwnerId: seller.userId } });
    const assigned = await prisma.opportunity.create({ data: { ...base, name: prefix + '_已分配', ownerId: colleague.userId, salesOwnerId: seller.userId } });
    await prisma.opportunity.create({ data: { name: prefix + '_另一销售域', customerId: externalCustId, salesType: 'EXTERNAL', ownerId: seller.userId } });
    const filter = { search: prefix, sortBy: 'name', sortOrder: 'asc' as const };
    const ids = async (viewer: ServiceContext) => (await oppService.listOpportunities(filter, viewer, 'mine')).list.map(row => row.id);

    const defaultList = await oppService.listOpportunities(filter, seller);
    expect(defaultList.total).toBe(1);
    expect(defaultList.list.map(row => row.id)).toEqual([legacy.id]);
    const othersList = await oppService.listOpportunities(filter, colleague);
    expect(othersList.total).toBe(1);
    expect(othersList.list.map(row => row.id)).toEqual([assigned.id]);
    const adminList = await oppService.listOpportunities({ ...filter, salesType: 'INTERNAL' }, ctx('ALL'));
    expect(adminList.total).toBe(3);
    expect(new Set(adminList.list.map(row => row.id))).toEqual(new Set([legacy.id, pooled.id, assigned.id]));
    expect(await ids(seller)).toEqual([legacy.id]);
    expect(await ids(colleague)).toEqual([assigned.id]);
    expect((await oppService.listPool(seller, { search: prefix })).list.map(row => row.id)).toEqual([pooled.id]);

    await oppService.claimOpportunityPool(pooled.id, seller);
    expect((await oppService.listPool(seller, { search: prefix })).total).toBe(0);
    expect(await ids(colleague)).toEqual([assigned.id]);
    const mine = await ids(seller);
    expect(new Set(mine)).toEqual(new Set([legacy.id, pooled.id]));
    expect((await oppService.listOpportunities(filter, seller)).list.map(row => row.id)).toEqual(mine);
    const second = await oppService.listOpportunities({ ...filter, skip: 1, take: 1 }, seller, 'mine');
    expect(second.total).toBe(2);
    expect(second.list.map(row => row.id)).toEqual(mine.slice(1));
    expect((await oppService.listOpportunities({ search: prefix + '_已分配' }, seller, 'mine')).total).toBe(0);

    await oppService.returnOpportunityPool(pooled.id, seller);
    expect(await ids(seller)).toEqual([legacy.id]);
    expect((await oppService.listOpportunities(filter, seller)).list.map(row => row.id)).toEqual([legacy.id]);
    expect((await oppService.listPool(seller, { search: prefix })).list.map(row => row.id)).toEqual([pooled.id]);
  });

  it('内销销售列表 => 仅 INTERNAL', async () => {
    const { list } = await oppService.listOpportunities({}, ctx('INTERNAL'));
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((o: any) => o.salesType === 'INTERNAL')).toBe(true);
  });

  it('内销销售查外销客户商机详情 => 403', async () => {
    const extOpp = await prisma.opportunity.create({ data: { name: `${MARK}_外销商机详情`, customerId: externalCustId, salesType: 'EXTERNAL', salesOwnerId: 'ut-user-opp' } });
    let err: unknown;
    try {
      await oppService.getOpportunity(extOpp.id, ctx('INTERNAL'));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(403);
  });
});
