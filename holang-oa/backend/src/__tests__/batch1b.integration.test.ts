import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { prisma } from '../config/database';
import * as contractService from '../services/contract.service';
import * as piService from '../services/pi.service';
import * as quoteService from '../services/quote.service';
import * as oppRepo from '../repositories/opportunity.repository';
import * as productRepo from '../repositories/product.repository';
import * as orderController from '../controllers/order.controller';
import * as paymentController from '../controllers/payment.controller';
import { getMyCurrentTarget } from '../controllers/target.controller';
import { confirmationMonth, confirmedSalesForUser } from '../services/confirmed-sales.service';
import { orderNetAmount } from '../services/order-net';
import { AppError } from '../middleware/errorHandler';
import type { ServiceContext } from '../services/types';
import { OpportunityStage } from '../constants/enums';
import type { AuthRequest } from '../middleware/auth';

const MARK = '批次1B_INTEG';

function ctx(scope: 'INTERNAL' | 'EXTERNAL' | 'ALL', userId: string, role: string): ServiceContext {
  return { userId, scope, role, traceId: 'ut-trace' };
}

function mockRes() {
  const res: any = { statusCode: 200, _json: undefined as any };
  res.json = (body: any) => {
    res._json = body;
    return res;
  };
  res.status = (c: number) => {
    res.statusCode = c;
    return res;
  };
  res.setHeader = () => {};
  res.send = () => res;
  return res;
}

async function callCtrl(
  fn: (req: AuthRequest, res: any, next: (e?: any) => void) => Promise<void>,
  req: any
) {
  const res = mockRes();
  const errors: any[] = [];
  const next = (e: any) => errors.push(e);
  await fn(req as AuthRequest, res, next);
  return { res, errors };
}

function mockReq(opts: { userId: string; salesType: 'INTERNAL' | 'EXTERNAL' | 'ALL'; role: string; body?: any; params?: any }) {
  return {
    user: { id: opts.userId, name: 'UT', role: opts.role, salesType: opts.salesType },
    body: opts.body ?? {},
    params: opts.params ?? {},
    query: {},
    traceId: 'ut-trace',
  } as any;
}

let userId = 'ut-user-integ';
let internalCustId = '';
let otherInternalCustId = '';
let externalCustId = '';
let otherExternalCustId = '';
let productId = '';

beforeAll(async () => {
  await prisma.user.upsert({
    where: { id: userId },
    update: {},
    create: { id: userId, name: 'UT Integ', role: 'INTERNAL_SALES' },
  });
  const a = await prisma.customer.create({ data: { companyName: `${MARK}_内销客户`, salesType: 'INTERNAL' } });
  const b = await prisma.customer.create({ data: { companyName: `${MARK}_外销客户`, salesType: 'EXTERNAL' } });
  const p = await prisma.product.create({ data: { name: `${MARK}_设备`, unitPrice: 1500 } });
  internalCustId = a.id;
  otherInternalCustId = (await prisma.customer.create({ data: { companyName: `${MARK}_另一内销客户`, salesType: 'INTERNAL' } })).id;
  externalCustId = b.id;
  productId = p.id;
});

afterAll(async () => {
  await prisma.payment.deleteMany({ where: { customerId: { in: [internalCustId, externalCustId] } } });
  await prisma.order.deleteMany({ where: { customerId: { in: [internalCustId, externalCustId] } } });
  await prisma.contract.deleteMany({ where: { customerId: internalCustId } });
  await prisma.pi.deleteMany({ where: { customerId: externalCustId } });
  await prisma.quote.deleteMany({ where: { customerId: { in: [internalCustId, externalCustId] } } });
  await prisma.opportunity.deleteMany({ where: { customerId: { in: [internalCustId, otherInternalCustId, externalCustId, otherExternalCustId] } } });
  await prisma.customer.deleteMany({ where: { companyName: { contains: MARK } } });
  await prisma.product.deleteMany({ where: { name: { contains: MARK } } });
  await prisma.$disconnect();
});

/** 走完「商机WIN→报价→接受→合同/PI→确认」前置，返回已确认的内销合同或外销 PI */
async function buildConfirmedInternalContract() {
  const opp = await oppRepo.createOpportunity({
    name: `${MARK}_内销商机`,
    customerId: internalCustId,
    expectedAmount: 1500,
    stage: OpportunityStage.WON,
    winProbability: 100,
    salesType: 'INTERNAL',
    salesOwnerId: userId,
  });
  const q = await quoteService.createQuote(
    { customerId: internalCustId, items: [{ productId, quantity: 1 }], opportunityId: opp.id },
    ctx('INTERNAL', userId, 'INTERNAL_SALES')
  );
  const accepted = await quoteService.acceptQuote(q.id, ctx('INTERNAL', userId, 'INTERNAL_SALES'));
  const contract = await contractService.createContract(
    { customerId: internalCustId, quoteRef: accepted.id, amount: 1500 },
    ctx('INTERNAL', userId, 'INTERNAL_SALES')
  );
  return contractService.confirmContract(contract.id, ctx('INTERNAL', userId, 'INTERNAL_SALES'));
}

async function buildConfirmedExternalPi() {
  const opp = await oppRepo.createOpportunity({
    name: `${MARK}_外销商机`,
    customerId: externalCustId,
    expectedAmount: 3000,
    stage: OpportunityStage.WON,
    winProbability: 100,
    salesType: 'EXTERNAL',
    salesOwnerId: userId,
  });
  const q = await quoteService.createQuote(
    { customerId: externalCustId, items: [{ productId, quantity: 2 }], opportunityId: opp.id },
    ctx('EXTERNAL', userId, 'EXTERNAL_SALES')
  );
  const accepted = await quoteService.acceptQuote(q.id, ctx('EXTERNAL', userId, 'EXTERNAL_SALES'));
  const pi = await piService.createPi(
    { customerId: externalCustId, quoteRef: accepted.id, amount: 3000 },
    ctx('EXTERNAL', userId, 'EXTERNAL_SALES')
  );
  return { ...await piService.confirmPi(pi.id, ctx('EXTERNAL', userId, 'EXTERNAL_LEAD')), sourceId: opp.id };
}

describe('D1/D2/D3 集成：内销 MVP 主闭环（商机→报价→合同→订单→回款）', () => {
  it('订单首次确认才计入个人未税业绩，后续交付或回款不重记', async () => {
    const seller = await prisma.user.create({ data: { name: '模拟业绩负责人', role: 'INTERNAL_SALES' } });
    const contract = await buildConfirmedInternalContract();
    const request = mockReq({ userId: seller.id, role: 'INTERNAL_SALES', salesType: 'INTERNAL' });
    const current = async () => (await callCtrl(getMyCurrentTarget, request)).res._json.data;
    await oppRepo.createOpportunity({ customerId: internalCustId, name: '仅作预测', salesType: 'INTERNAL',
      salesOwnerId: seller.id, stage: OpportunityStage.WON, expectedAmount: 999999, winProbability: 100 });
    const { res: created } = await callCtrl(orderController.createOrder, { ...request, body: {
      customerId: internalCustId, contractId: contract.id, salesOwnerId: seller.id, orderDate: '2020-01-01',
      amount: 113000, amountWithoutTax: 100000, taxRate: 13, status: 'pending',
    } });
    expect(created.statusCode).toBe(201);
    const id = created._json.data.id;
    expect((await current()).actualByCurrency).toEqual({});
    for (const status of ['confirmed', 'CONFIRMED', 'delivered']) {
      expect((await callCtrl(orderController.updateOrder, { ...request, params: { id }, body: { status } })).errors).toHaveLength(0);
    }
    expect((await callCtrl(paymentController.createPayment, { ...request, body: {
      customerId: internalCustId, orderId: id, amount: 56500, status: 'RECEIVED',
    } })).errors).toHaveLength(0);
    expect(await current()).toMatchObject({ actualAmount: 100000, actualByCurrency: { CNY: 100000 },
      bonusBaseByCurrency: { CNY: 100000 }, pendingReview: 0 });
    const events = await prisma.auditLog.findMany({ where: { entity: 'order_confirmation', entityId: id } });
    expect(events).toHaveLength(1);
    expect((await confirmedSalesForUser(seller.id, new Date(0), events[0].createdAt)).byCurrency).toEqual({});
    await callCtrl(orderController.updateOrder, { ...request, params: { id }, body: { amount: 226000, amountWithoutTax: 200000 } });
    const amended = await callCtrl(orderController.getOrderById, { ...request, params: { id } });
    expect(amended.res._json.data).toMatchObject({ salesNetAmount: 200000, confirmation: { netAmount: 100000, currency: 'CNY', ownerKnown: true } });
    expect((await current()).actualAmount).toBe(100000);
    const pi = await buildConfirmedExternalPi();
    const external = await callCtrl(orderController.createOrder, { ...request, body: {
      customerId: externalCustId, piId: pi.id, salesOwnerId: seller.id, amount: 3000, taxRate: 0, status: 'CONFIRMED',
    }, user: { ...request.user, id: userId, role: 'ADMIN', salesType: 'ALL' } });
    expect(external.res.statusCode).toBe(201);
    const combined = await callCtrl(getMyCurrentTarget, { ...request, user: { ...request.user, salesType: 'ALL' } });
    expect(combined.res._json.data).toMatchObject({ actualAmount: null, actualByCurrency: { CNY: 100000, USD: 3000 }, progress: null });
    expect((await current()).actualByCurrency).toEqual({ CNY: 100000 });
    await callCtrl(orderController.createOrder, { ...request, body: { customerId: internalCustId,
      contractId: contract.id, salesOwnerId: seller.id, status: 'CONFIRMED', amount: 113, taxRate: 13 } });
    expect(await current()).toMatchObject({ actualAmount: null, pendingReview: 1, actualByCurrency: { CNY: 100000 } });
  });

  it('手工单的姓名和经办人不决定业绩；有来源的订单只计给商机负责人', async () => {
    const operator = await prisma.user.create({ data: { name: '模拟录单甲', role: 'INTERNAL_SALES' } });
    const owner = await prisma.user.create({ data: { name: '模拟销售乙', role: 'INTERNAL_SALES' } });
    const contract = await buildConfirmedInternalContract();
    const requestFor = (id: string) => mockReq({ userId: id, role: 'INTERNAL_SALES', salesType: 'INTERNAL' });
    const request = requestFor(operator.id);
    const monthly = async (id: string) => (await callCtrl(getMyCurrentTarget, requestFor(id))).res._json.data;
    const expectMonthly = async (id: string, amounts: Record<string, number>) => {
      const result = await monthly(id);
      expect(result.actualByCurrency).toEqual(amounts);
      expect(result.bonusBaseByCurrency).toEqual(amounts);
    };
    const body = { customerId: internalCustId, contractId: contract.id, taxRate: 13 };
    const manual = await callCtrl(orderController.createOrder, { ...request, body: {
      ...body, salesPerson: owner.name, status: 'confirmed', amount: 11300, amountWithoutTax: 10000,
    } });
    expect(manual.res.statusCode).toBe(201);
    const manualId = manual.res._json.data.id;
    const detail = await callCtrl(orderController.getOrderById, { ...request, params: { id: manualId } });
    expect(detail.res._json.data).toMatchObject({ salesPerson: owner.name, salesOwnerId: null, opportunityId: null,
      confirmation: { netAmount: 10000, currency: 'CNY', ownerKnown: false } });
    const event = await prisma.auditLog.findFirstOrThrow({ where: { entity: 'order_confirmation', entityId: manualId } });
    expect(event.userId).toBe(operator.id);
    expect(JSON.parse(event.detail!)).toMatchObject({ salesOwnerId: null, netAmount: 10000 });
    await expectMonthly(operator.id, {});
    await expectMonthly(owner.id, {});

    const source = await oppRepo.createOpportunity({ name: '已核实负责人商机', customerId: internalCustId,
      salesType: 'INTERNAL', salesOwnerId: owner.id, stage: OpportunityStage.WON, expectedAmount: 25000, winProbability: 100 });
    const sourced = await callCtrl(orderController.createOrder, { ...request, body: {
      ...body, opportunityId: source.id, salesPerson: operator.name, status: 'pending', amount: 22600, amountWithoutTax: 20000,
    } });
    expect(sourced.res.statusCode).toBe(201);
    const sourcedId = sourced.res._json.data.id;
    await expectMonthly(owner.id, {});
    expect((await callCtrl(orderController.updateOrder, { ...request, params: { id: sourcedId },
      body: { status: 'confirmed' } })).errors).toHaveLength(0);
    const confirmed = await prisma.auditLog.findFirstOrThrow({ where: { entity: 'order_confirmation', entityId: sourcedId } });
    expect(confirmed.userId).toBe(operator.id);
    expect(JSON.parse(confirmed.detail!)).toMatchObject({ salesOwnerId: owner.id, netAmount: 20000, currency: 'CNY' });
    await expectMonthly(operator.id, {});
    await expectMonthly(owner.id, { CNY: 20000 });
  });

  it('未税未知不以含税代替；上海月末确认使用左闭右开区间', () => {
    expect(orderNetAmount({ amount: 113, amountWithoutTax: null, taxRate: 13 })).toBeNull();
    expect(orderNetAmount({ amount: 10, amountWithoutTax: null, taxRate: 0 })).toBe(10);
    expect(orderNetAmount({ amount: 0, amountWithoutTax: 0, taxRate: 13 })).toBe(0);
    const november = confirmationMonth(new Date('2026-11-30T15:59:59.999Z'));
    const december = confirmationMonth(new Date('2026-11-30T16:00:00.000Z'));
    expect(november.month).toBe(11);
    expect(december.month).toBe(12);
    expect(november.end).toEqual(december.start);
  });
  it('CR-04 商机转订单：订单关联、审计和客户跟进一致', async () => {
    const contract = await buildConfirmedInternalContract();
    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: contract.quoteRef! } });
    const opportunity = await prisma.opportunity.findUniqueOrThrow({ where: { id: quote.opportunityId! } });
    const { res, errors } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: internalCustId, opportunityId: opportunity.id, contractId: contract.id, amount: 1500 },
    }));
    expect(errors).toHaveLength(0);
    expect(res.statusCode).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: res._json.data.id } });
    expect(order).toMatchObject({ opportunityId: opportunity.id, customerId: internalCustId, contractId: contract.id });
    expect(order.orderCode).toBeTruthy();

    const logs = await prisma.auditLog.findMany({ where: { entity: 'orders', entityId: order.id, action: 'WRITE' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ result: 'SUCCESS', userId, salesType: 'INTERNAL' });
    expect(JSON.parse(logs[0].detail!)).toMatchObject({
      handoffFromOpportunity: true, opportunityId: opportunity.id, customerId: internalCustId, orderCode: order.orderCode,
    });

    const notes = await prisma.followUp.findMany({
      where: { customerId: internalCustId, method: 'SYSTEM', content: { contains: order.orderCode! } },
    });
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toContain(opportunity.name);
    expect(notes[0].userId).toBe(userId);
  });

  it('全链路接实：合同 CONFIRMED → 建订单 → 登记回款 成功', async () => {
    const contract = await buildConfirmedInternalContract();

    const { res: orderRes, errors: orderErr } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: internalCustId, contractId: contract.id, amount: 1500 },
    }));
    expect(orderErr).toHaveLength(0);
    expect(orderRes._json.code).toBe(0);
    const order = orderRes._json.data;
    expect(order.contractId).toBe(contract.id);
    expect(order.opportunityId).toBeNull();
    expect(order.status).toBe('CONFIRMED');

    const { res: payRes, errors: payErr } = await callCtrl(paymentController.createPayment, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: internalCustId, orderId: order.id, amount: 800 },
    }));
    expect(payErr).toHaveLength(0);
    expect(payRes._json.code).toBe(0);
    const payment = payRes._json.data;
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored).toMatchObject({ salesType: 'INTERNAL', orderId: order.id, customerId: internalCustId, amount: 800 });
    const { res: listRes, errors: listErrors } = await callCtrl(paymentController.getPayments, {
      ...mockReq({ userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES' }),
      query: { salesType: 'INTERNAL', customerId: internalCustId },
    });
    expect(listErrors).toHaveLength(0);
    expect(listRes._json.data.list.filter((row: { id: string }) => row.id === payment.id)).toHaveLength(1);
  });

  it.each([null, 'UNKNOWN'])('CR-05 来源订单分类为 %s：不生成无法归类的回款', async salesType => {
    const order = await prisma.order.create({ data: { customerId: internalCustId, status: 'CONFIRMED', salesType, amount: 800 } });
    const { errors } = await callCtrl(paymentController.createPayment, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: internalCustId, orderId: order.id, amount: 80, salesType: 'INTERNAL' },
    }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ statusCode: 409, message: '关联订单未明确内销或外销，不能登记回款' });
    expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('内销订单缺少 contractId => 400（闭环强制）', async () => {
    const { errors } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: internalCustId, amount: 1500 },
    }));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toBeInstanceOf(AppError);
    expect((errors[0] as AppError).statusCode).toBe(400);
  });

  it('内销建单只能选择订单客户自己的已确认合同', async () => {
    const contract = await buildConfirmedInternalContract();
    const { errors } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: otherInternalCustId, contractId: contract.id, amount: 1500 },
    }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ statusCode: 400, message: '内销合同与订单客户不一致' });
    expect(await prisma.order.count({ where: { customerId: otherInternalCustId } })).toBe(0);
  });

  it('CR-04 来源商机客户不符或商机不存在：不建单且不写交接留痕', async () => {
    const contract = await buildConfirmedInternalContract();
    const otherSource = await prisma.opportunity.create({
      data: { name: `${MARK}_另一客户商机`, customerId: otherInternalCustId, salesType: 'INTERNAL' },
    });
    const counts = () => Promise.all([
      prisma.order.count(),
      prisma.auditLog.count({ where: { entity: 'orders', result: 'SUCCESS' } }),
      prisma.followUp.count({ where: { method: 'SYSTEM' } }),
    ]);
    const before = await counts();
    for (const [opportunityId, statusCode, message] of [
      [otherSource.id, 400, '来源商机与订单客户不一致'],
      [`${otherSource.id}-absent`, 404, '来源商机不存在'],
    ] as const) {
      const { errors } = await callCtrl(orderController.createOrder, mockReq({
        userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
        body: { customerId: internalCustId, contractId: contract.id, opportunityId, amount: 1500 },
      }));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ statusCode, message });
      expect(await counts()).toEqual(before);
    }
  });

  it('回款关联未确认(DRAFT)订单 => 409（闭环强制）', async () => {
    const contract = await buildConfirmedInternalContract();
    const { res: orderRes } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: internalCustId, contractId: contract.id, amount: 1500, status: 'DRAFT' },
    }));
    const draftOrder = orderRes._json.data;

    const { errors } = await callCtrl(paymentController.createPayment, mockReq({
      userId, salesType: 'INTERNAL', role: 'INTERNAL_SALES',
      body: { customerId: internalCustId, orderId: draftOrder.id, amount: 500 },
    }));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toBeInstanceOf(AppError);
    expect((errors[0] as AppError).statusCode).toBe(409);
  });
});

describe('D1/D2/D3 集成：外销 MVP 主闭环（商机→报价→PI→订单→回款）', () => {
  it('全链路接实：PI CONFIRMED → 建订单 → 登记回款 成功', async () => {
    const pi = await buildConfirmedExternalPi();

    const { res: orderRes, errors: orderErr } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'EXTERNAL', role: 'EXTERNAL_SALES',
      body: { submissionId: randomUUID(), customerId: externalCustId, opportunityId: pi.sourceId, piId: pi.id, amount: 3000, amountWithoutTax: 3000, taxRate: 0 },
    }));
    expect(orderErr).toHaveLength(0);
    expect(orderRes._json.code).toBe(0);
    const order = orderRes._json.data;
    expect(order.piId).toBe(pi.id);
    expect(order.status).toBe('pending');
    const reviewed = await callCtrl(orderController.updateOrder, mockReq({
      userId, salesType: 'ALL', role: 'ADMIN', params: { id: order.id }, body: { status: 'confirmed' },
    }));
    expect(reviewed.errors).toHaveLength(0);

    const { res: payRes, errors: payErr } = await callCtrl(paymentController.createPayment, mockReq({
      userId, salesType: 'EXTERNAL', role: 'EXTERNAL_SALES',
      body: { customerId: externalCustId, orderId: order.id, amount: 1500 },
    }));
    expect(payErr).toHaveLength(0);
    expect(payRes._json.code).toBe(0);
    expect(payRes._json.data.salesType).toBe('EXTERNAL');
    const { res: detail } = await callCtrl(paymentController.getPaymentById, mockReq({
      userId, salesType: 'EXTERNAL', role: 'EXTERNAL_SALES', params: { id: payRes._json.data.id },
    }));
    expect(detail._json.data).toMatchObject({ piCurrency: pi.currency, amount: 1500, orderId: order.id });
    const { errors: currencyErrors } = await callCtrl(paymentController.createPayment, mockReq({
      userId, salesType: 'EXTERNAL', role: 'EXTERNAL_SALES',
      body: { customerId: externalCustId, orderId: order.id, amount: 250, currency: 'EUR' },
    }));
    expect(currencyErrors[0]).toMatchObject({ statusCode: 409 });
    expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('外销订单缺少 piId => 400（闭环强制）', async () => {
    const { errors } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'EXTERNAL', role: 'EXTERNAL_SALES',
      body: { customerId: externalCustId, amount: 3000 },
    }));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toBeInstanceOf(AppError);
    expect((errors[0] as AppError).statusCode).toBe(400);
  });

  it('外销回款从本单取原币，缺 PI 不归币，编辑不能改变计价币种', async () => {
    const usdPi = await buildConfirmedExternalPi();
    const context = ctx('EXTERNAL', userId, 'EXTERNAL_SALES');
    const euroDraft = await piService.createPi({ customerId: externalCustId, currency: 'EUR', amount: 35 }, context);
    const euroPi = await piService.confirmPi(euroDraft.id, context);
    const customer = { customerId: externalCustId, salesType: 'EXTERNAL' };
    const stored = [];
    for (const piId of [usdPi.id, euroPi.id, null]) {
      const order = await prisma.order.create({ data: { ...customer, piId } });
      const payment = await prisma.payment.create({ data: { ...customer, orderId: order.id, amount: 35 } });
      stored.push(payment);
    }
    const request = mockReq({ userId, salesType: 'EXTERNAL', role: 'EXTERNAL_SALES' });
    const { res: list } = await callCtrl(paymentController.getPayments, { ...request, query: { customerId: externalCustId, pageSize: '100' } });
    expect(stored.map(payment => list._json.data.list.find(row => row.id === payment.id)?.piCurrency)).toEqual(['USD', 'EUR', null]);
    const { errors } = await callCtrl(paymentController.updatePayment, {
      ...request, params: { id: stored[0].id }, body: { orderId: stored[1].orderId, status: 'RECEIVED' },
    });
    expect(errors[0]).toMatchObject({ statusCode: 409 });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: stored[0].id } })).toMatchObject({ orderId: stored[0].orderId, status: 'PENDING' });
  });

  it('改选外销客户后不能沿用原客户的已确认 PI', async () => {
    const pi = await buildConfirmedExternalPi();
    const customer = await prisma.customer.create({ data: { companyName: `${MARK}_改选外销客户`, salesType: 'EXTERNAL' } });
    otherExternalCustId = customer.id;
    const source = await prisma.opportunity.create({ data: { name: '合成来源', customerId: customer.id, salesOwnerId: userId, salesType: 'EXTERNAL' } });
    const { errors } = await callCtrl(orderController.createOrder, mockReq({
      userId, salesType: 'EXTERNAL', role: 'EXTERNAL_SALES',
      body: { submissionId: randomUUID(), customerId: customer.id, opportunityId: source.id, piId: pi.id, amount: 3000, amountWithoutTax: 3000, taxRate: 0 },
    }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ statusCode: 400, message: '请选择该客户已确认且原币明确的 PI' });
    expect(await prisma.order.count({ where: { piId: pi.id } })).toBe(0);
  });

  it('普通外销建单只认本人非公海来源，不允许确认或指派归属', async () => {
    const pi = await buildConfirmedExternalPi();
    const request = mockReq({ userId, role: 'EXTERNAL_SALES', salesType: 'EXTERNAL' });
    const body = { submissionId: randomUUID(), customerId: externalCustId, piId: pi.id, opportunityId: pi.sourceId, amount: 37, amountWithoutTax: 37, taxRate: 0 };
    for (const changes of [{ status: 'confirmed' }, { salesOwnerId: '非本人' }]) {
      expect((await callCtrl(orderController.createOrder, { ...request, body: { ...body, ...changes } })).errors[0]).toMatchObject({ statusCode: 403 });
    }
    for (const changes of [{ ownerId: '其他经办人' }, { ownerId: userId, inPublicPool: true }]) {
      await prisma.opportunity.update({ where: { id: pi.sourceId }, data: changes });
      expect((await callCtrl(orderController.getExportHandoffSource, { ...request, params: { id: pi.sourceId } })).errors[0]).toMatchObject({ statusCode: 404 });
      expect((await callCtrl(orderController.createOrder, { ...request, body })).errors[0]).toMatchObject({ statusCode: 404 });
    }
    expect(await prisma.order.count({ where: { opportunityId: pi.sourceId } })).toBe(0);
    const draft = await prisma.order.create({ data: { customerId: externalCustId, salesType: 'EXTERNAL', status: 'pending' } });
    expect((await callCtrl(orderController.updateOrder, { ...request, params: { id: draft.id }, body: { status: 'confirmed' } })).errors[0]).toMatchObject({ statusCode: 403 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe('pending');
    expect(await prisma.auditLog.count({ where: { entity: 'order_confirmation', entityId: draft.id } })).toBe(0);
  });

  it('外销建单回执可重取，内容冲突拒绝，新提交允许同 PI 同额分单', async () => {
    const pi = await buildConfirmedExternalPi();
    const request = mockReq({ userId, role: 'EXTERNAL_SALES', salesType: 'EXTERNAL' });
    const body = { submissionId: randomUUID(), opportunityId: pi.sourceId, customerId: externalCustId, piId: pi.id,
      status: 'pending', orderDate: '2026-11-26', amount: 18.75, amountWithoutTax: 18.75, taxRate: 0 };
    const submit = (changes = {}) => callCtrl(orderController.createOrder, { ...request, body: { ...body, ...changes } });
    const first = await submit(), retry = await submit();
    expect(first.res.statusCode).toBe(201);
    expect(retry.res._json.data.id).toBe(first.res._json.data.id);
    expect(retry.res._json.data.replayed).toBe(true);
    expect(retry.res.statusCode).toBe(200);
    expect((await submit({ amount: 28, amountWithoutTax: 28 })).errors[0]).toMatchObject({ statusCode: 409 });
    expect((await submit({ orderDate: '2026-11-27' })).errors[0]).toMatchObject({ statusCode: 409 });
    expect((await submit({ submissionId: undefined })).errors[0]).toMatchObject({ statusCode: 400 });
    const separateKey = randomUUID();
    const simultaneous = await Promise.all([submit({ submissionId: separateKey }), submit({ submissionId: separateKey })]);
    expect(simultaneous.map(result => result.res.statusCode).sort()).toEqual([200, 201]);
    expect(simultaneous[0].res._json.data.id).toBe(simultaneous[1].res._json.data.id);
    expect(simultaneous[0].res._json.data.id).not.toBe(first.res._json.data.id);
    expect(await prisma.order.count({ where: { opportunityId: pi.sourceId } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { entity: 'orders', entityId: first.res._json.data.id } })).toBe(1);
    const orderId = first.res._json.data.id;
    const review = await callCtrl(orderController.updateOrder, mockReq({
      userId, role: 'ADMIN', salesType: 'ALL', params: { id: orderId }, body: { status: 'confirmed' },
    }));
    expect(review.errors).toHaveLength(0);
    expect((await submit()).res._json.data).toMatchObject({ id: orderId, status: 'pending', replayed: true });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('confirmed');
    expect(await prisma.auditLog.count({ where: { entity: 'order_confirmation', entityId: orderId } })).toBe(1);
    await prisma.opportunity.update({ where: { id: pi.sourceId }, data: { inPublicPool: true } });
    expect((await submit()).errors[0]).toMatchObject({ statusCode: 404 });
  });
});
