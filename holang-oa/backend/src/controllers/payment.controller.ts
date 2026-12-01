import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { currentScope } from '../middleware/salesType';
import { assertOrderConfirmed } from '../services/deal-flow.service';
import { orderPiCurrencies } from '../services/order-pi-currency';

const prisma = new PrismaClient();

const paymentOrderSelect = { id: true, orderCode: true, businessLine: true, piId: true, salesType: true, customerId: true } as const;

async function withPiCurrency<T extends { salesType: string | null; customerId: string; order: {
  id: string; orderCode: string | null; businessLine: string; piId: string | null; salesType: string | null; customerId: string
} | null }>(payments: T[]) {
  const orders = payments.flatMap(payment =>
    payment.salesType === 'EXTERNAL' && payment.order?.customerId === payment.customerId ? [payment.order] : []
  );
  const currencies = await orderPiCurrencies(prisma, orders);
  return payments.map(payment => {
    const order = payment.order;
    return {
      ...payment, order: order ? { id: order.id, orderCode: order.orderCode, businessLine: order.businessLine } : null,
      piCurrency: payment.salesType === 'EXTERNAL' && order?.customerId === payment.customerId ? currencies.get(order.id) ?? null : null,
    };
  });
}

/**
 * Get all payments with pagination, search and businessLine filter
 */
export const getPayments = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const {
      page = '1',
      pageSize = '20',
      search = '',
      status = '',
      businessLine = '',
      customerId = '',
      salesType = '',
    } = req.query as Record<string, string>;

    const pageNum = parseInt(page);
    const pageSizeNum = parseInt(pageSize);
    const skip = (pageNum - 1) * pageSizeNum;

    const where: any = {};

    if (search) {
      where.OR = [
        { paymentCode: { contains: search } },
        { customer: { companyName: { contains: search } } },
        { payerAccount: { contains: search } },
      ];
    }

    if (status) {
      where.status = status;
    }

    // Filter by businessLine via related order (内销 INDUSTRIAL / 外销 RETAIL)
    if (businessLine) {
      where.OR = [
        { order: { businessLine } },
        { customer: { businessLine } },
      ];
    }

    // Filter by salesType (内销 INTERNAL / 外销 EXTERNAL)
    if (salesType) {
      where.salesType = salesType.toUpperCase();
    }

    // Filter by customerId
    if (customerId) {
      where.customerId = customerId;
    }

    const total = await prisma.payment.count({ where });

    const payments = await prisma.payment.findMany({
      where,
      include: {
        customer: { select: { id: true, companyName: true, businessLine: true } },
        order: { select: paymentOrderSelect },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSizeNum,
    });

    res.json({
      code: 0,
      message: '获取成功',
      data: {
        list: await withPiCurrency(payments),
        pagination: {
          page: pageNum,
          pageSize: pageSizeNum,
          total,
          totalPages: Math.ceil(total / pageSizeNum),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get payment by ID
 */
export const getPaymentById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;

    const payment = await prisma.payment.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, companyName: true, businessLine: true } },
        order: { select: paymentOrderSelect },
      },
    });

    if (!payment) {
      return res.status(404).json({ code: 404, message: '回款记录不存在', data: null });
    }

    res.json({ code: 0, message: '获取成功', data: (await withPiCurrency([payment]))[0] });
  } catch (error) {
    next(error);
  }
};

const PAYMENT_FIELDS = [
  'paymentCode', 'orderId', 'type', 'status', 'paymentMethod', 'payerAccount',
  'customerAccount', 'confirmedFinance', 'invoiceConfirm', 'applicantId',
  'flowStatus', 'voucher', 'remark',
] as const;
const PAYMENT_DATE = new Set(['plannedDate', 'receivedDate', 'confirmedFinanceDate', 'applyDate']);
const PAYMENT_NUM = new Set(['amount', 'paymentRatio']);

const toDate = (v: any) => (v && v !== '' ? new Date(v) : null);
const toNum = (v: any, fallback: number | null) =>
  v === '' || v === undefined || v === null ? fallback : Number(v);

function buildPaymentData(body: any, isUpdate: boolean) {
  const data: any = {};
  // 未提供的字段跳过：创建时由 DB 默认值/约束决定（避免对 status 等非空列写入 null）；更新时保持不变
  for (const f of PAYMENT_FIELDS) {
    if (body[f] === undefined) continue;
    data[f] = body[f];
  }
  for (const f of PAYMENT_DATE) {
    if (body[f] === undefined) continue;
    data[f] = toDate(body[f]);
  }
  for (const f of PAYMENT_NUM) {
    if (body[f] === undefined) continue;
    data[f] = toNum(body[f], f === 'amount' ? 0 : null);
  }
  return data;
}

async function nextPaymentCode(): Promise<string> {
  const year = new Date().getFullYear();
  const count = await prisma.payment.count();
  return `PAY${year}${String(count + 1).padStart(6, '0')}`;
}

export const createPayment = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = req.body || {};
    if (!body.customerId) {
      return res.status(400).json({ code: 400, message: '客户ID不能为空', data: null });
    }
    const data: any = { customerId: body.customerId, ...buildPaymentData(body, false) };

    // 闭环校验：订单确认后处于有效履约状态才可登记回款（D1 状态机）
    if (!body.orderId) {
      throw new AppError('登记回款必须关联一份订单(orderId)', 400);
    }
    const _order = await prisma.order.findUnique({ where: { id: body.orderId } });
    assertOrderConfirmed(_order);
    const orderSalesType = _order.salesType;
    if (orderSalesType !== 'INTERNAL' && orderSalesType !== 'EXTERNAL') {
      throw new AppError('关联订单未明确内销或外销，不能登记回款', 409);
    }

    // 域隔离：非全域调用者只能登记本域订单回款（复用 enforceSalesTypeScope 注入的 req.scope）
    const callerScope = currentScope(req);
    if (callerScope !== 'ALL' && orderSalesType !== callerScope) {
      throw new AppError('无权为该销售域的订单登记回款', 403);
    }
    // 归属一致性：回款客户须与订单客户一致
    if (_order.customerId && body.customerId && _order.customerId !== body.customerId) {
      throw new AppError('回款客户与订单客户不一致', 400);
    }
    if (orderSalesType === 'EXTERNAL') {
      const currency = (await orderPiCurrencies(prisma, [_order])).get(_order.id);
      if (!currency) throw new AppError('无法核实订单 PI 原币，不能登记外销回款', 409);
      if (body.currency !== undefined && body.currency !== currency) {
        throw new AppError('仅支持按订单 PI 原币登记，请核对币种', 409);
      }
    }

    // 防重复：同订单 + 同金额 + 同日（按 createdAt 自然日）已存在回款则拒绝
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(); endOfDay.setHours(23, 59, 59, 999);
    const dup = await prisma.payment.findFirst({
      where: { orderId: body.orderId, amount: body.amount, createdAt: { gte: startOfDay, lte: endOfDay } },
    });
    if (dup) {
      throw new AppError('疑似重复回款：同日同订单同金额已存在回款记录', 409);
    }

    // 回款单号后端统一生成（PAY+year+6位），根除前端假号同日重号
    if (!data.paymentCode) {
      data.paymentCode = await nextPaymentCode();
    }

    const payment = await prisma.payment.create({
      data: { ...data, salesType: orderSalesType },
      include: {
        customer: { select: { id: true, companyName: true } },
        order: { select: { id: true, orderCode: true } },
      },
    });
    res.status(201).json({ code: 0, message: '创建成功', data: payment });
  } catch (error) {
    next(error);
  }
};

export const updatePayment = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const existing = await prisma.payment.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ code: 404, message: '回款记录不存在', data: null });
    const data = buildPaymentData(req.body || {}, true);
    const moneyChanged = (data.orderId !== undefined && data.orderId !== existing.orderId)
      || (data.amount !== undefined && data.amount !== existing.amount)
      || (data.status !== undefined && data.status !== existing.status);
    if (existing.salesType === 'EXTERNAL' && (moneyChanged || req.body?.currency !== undefined)) {
      const targetId = data.orderId === undefined ? existing.orderId : data.orderId;
      if (!existing.orderId || !targetId) throw new AppError('订单 PI 原币待核，不能修改回款金额、订单或状态', 409);
      const orders = await prisma.order.findMany({
        where: { id: { in: [existing.orderId, targetId] }, customerId: existing.customerId },
        select: { id: true, customerId: true, piId: true, salesType: true },
      });
      const currencies = await orderPiCurrencies(prisma, orders);
      const currency = currencies.get(existing.orderId);
      if (!currency || currency !== currencies.get(targetId) || (req.body?.currency !== undefined && req.body.currency !== currency)) {
        throw new AppError('仅支持按同一客户的相同 PI 原币修改回款', 409);
      }
    }
    const payment = await prisma.payment.update({
      where: { id },
      data,
      include: {
        customer: { select: { id: true, companyName: true } },
        order: { select: { id: true, orderCode: true } },
      },
    });
    res.json({ code: 0, message: '更新成功', data: payment });
  } catch (error) {
    next(error);
  }
};
