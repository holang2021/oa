import { Request, Response, NextFunction } from 'express';
import type { PrismaClient } from '@prisma/client';
import { prisma } from '../config/database';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertContractConfirmed, assertPiConfirmed } from '../services/deal-flow.service';
import { createAuditLog, exportSubmission, getOrderConfirmation, readExportReceipt, recordExportReceipt } from '../repositories/audit-log.repository';
import { orderPiCurrencies, piCurrencyCode } from '../services/order-pi-currency';
import { orderNetAmount } from '../services/order-net';
import { captureOrderConfirmation } from '../services/confirmed-sales.service';
import { firstConfirmTeamOrder, leadOrders } from '../services/lead-crm.service';

function ownedExportSource(userId: string, sourceId: string) {
  return { id: sourceId, salesType: 'EXTERNAL', customer: { salesType: 'EXTERNAL' }, inPublicPool: false,
    OR: [{ ownerId: userId }, { ownerId: null, salesOwnerId: userId }] };
}

export const getExportHandoffSource = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user?.id || req.user.role !== 'EXTERNAL_SALES') throw new AppError('无权使用外销销售交接', 403);
    const source = await prisma.opportunity.findFirst({
      where: ownedExportSource(req.user.id, req.params.id),
      select: { id: true, name: true, customer: { select: { id: true, companyName: true } } },
    });
    if (!source) throw new AppError('本人可交接的商机不存在', 404);
    const invoices = await prisma.pi.findMany({
      where: { customerId: source.customer.id, salesType: 'EXTERNAL', status: 'CONFIRMED' },
      select: { id: true, piNo: true, currency: true }, orderBy: { createdAt: 'desc' },
    });
    res.json({ code: 0, message: '获取成功', data: { ...source, invoices: invoices.map(pi => ({ ...pi, currency: piCurrencyCode(pi.currency) })) } });
  } catch (error) { next(error); }
};

/**
 * Get all orders with pagination and search
 */
export const getOrders = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (req.user?.role === 'EXTERNAL_LEAD') return res.json({ code: 0, data: await leadOrders(req.user, req.query) });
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
        { orderCode: { contains: search } },
        { customer: { companyName: { contains: search } } },
      ];
    }

    if (status) {
      where.status = status;
    }

    // Filter by businessLine (内销 INDUSTRIAL / 外销 RETAIL)
    if (businessLine) {
      where.businessLine = businessLine;
    }

    // Filter by salesType (内销 INTERNAL / 外销 EXTERNAL)
    if (salesType) {
      where.salesType = salesType.toUpperCase();
    }

    // Filter by customerId
    if (customerId) {
      where.customerId = customerId;
    }

    const total = await prisma.order.count({ where });

    const orders = await prisma.order.findMany({
      where,
      include: {
        customer: { select: { id: true, companyName: true, country: true } },
        salesOwner: { select: { id: true, name: true } },
        items: true,
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSizeNum,
    });

    const currencies = await orderPiCurrencies(prisma, orders);
    res.json({
      code: 0,
      message: '获取成功',
      data: {
        list: orders.map(order => ({ ...order, salesNetAmount: orderNetAmount(order), piCurrency: currencies.get(order.id) ?? null })),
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
 * Get order by ID
 */
export const getOrderById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (req.user?.role === 'EXTERNAL_LEAD') return res.json({ code: 0, data: (await leadOrders(req.user, {}, req.params.id)).list[0] });
    const { id } = req.params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, companyName: true, country: true } },
        salesOwner: { select: { id: true, name: true } },
        items: true,
      },
    });

    if (!order) {
      return res.status(404).json({ code: 404, message: '订单不存在', data: null });
    }

    const [currencies, confirmation] = await Promise.all([orderPiCurrencies(prisma, [order]), getOrderConfirmation(order.id)]);
    res.json({ code: 0, message: '获取成功', data: { ...order, confirmation, salesNetAmount: orderNetAmount(order), piCurrency: currencies.get(order.id) ?? null } });
  } catch (error) {
    next(error);
  }
};

const ORDER_FIELDS = [
  'orderCode', 'customerId', 'orderDate', 'status', 'businessLine', 'salesPerson', 'salesOwnerId',
  'salesMode', 'contractEntity', 'productType', 'endUser', 'amount', 'amountOriginal', 'amountWithoutTax',
  'totalCost', 'discount', 'discountRate', 'taxRate', 'collectedAmount', 'invoicedAmount', 'grossMargin',
  'unpaidAmount', 'expectedDeliveryDate', 'deliveryDate', 'receiver', 'receiverPhone', 'receiverAddress',
  'approvalStatus', 'flowStatus', 'paymentMethod', 'notes', 'specialReq', 'techAgreement', 'contractFile',
  'quotationId', 'opportunityId', 'contractId', 'piId',
] as const;
const ORDER_DATE = new Set(['orderDate', 'expectedDeliveryDate', 'deliveryDate']);
const ORDER_NUM = new Set([
  'amount', 'amountOriginal', 'amountWithoutTax', 'totalCost', 'discount', 'discountRate',
  'taxRate', 'collectedAmount', 'invoicedAmount', 'grossMargin', 'unpaidAmount',
]);
const toDate = (v: any) => (v && v !== '' ? new Date(v) : null);
const toNum = (v: any, fallback: number | null) =>
  v === '' || v === undefined || v === null ? fallback : Number(v);

function buildOrderData(body: any, isUpdate: boolean) {
  const data: any = {};
  for (const f of ORDER_FIELDS) {
    if (f === 'customerId') continue;
    const v = body[f];
    // 未提供的字段跳过：创建时由 DB 默认值/约束决定（避免对 status 等非空列写入 null）；更新时保持不变
    if (v === undefined) continue;
    if (ORDER_DATE.has(f)) data[f] = toDate(v);
    else if (ORDER_NUM.has(f)) data[f] = toNum(v, f === 'amount' ? 0 : null);
    else data[f] = v;
  }
  return data;
}

/** 取下一个订单号（OR + 年 + 6位序号，基于当前计数，与 quote/contract/customer 同构） */
async function nextOrderNumber(client: Pick<PrismaClient, 'order'> = prisma): Promise<string> {
  const year = new Date().getFullYear();
  const count = await client.order.count();
  return `OR${year}${String(count + 1).padStart(6, '0')}`;
}

export const createOrder = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (req.user?.role === 'EXTERNAL_LEAD') throw new AppError('外销主管只能首次确认已有的团队订单', 403);
    const body = req.body || {};
    if (!body.customerId) {
      return res.status(400).json({ code: 400, message: '客户ID不能为空', data: null });
    }
    const seller = req.user?.role === 'EXTERNAL_SALES' ? req.user : null;
    let data: any = { customerId: body.customerId, ...buildOrderData(body, false) };
    if (seller) {
      if (!seller.id || (body.status !== undefined && body.status !== 'pending') || body.salesOwnerId || body.contractId) {
        throw new AppError('外销销售仅可从本人商机创建待确认订单', 403);
      }
      if (![body.customerId, body.piId, body.opportunityId].every(value => typeof value === 'string' && value.trim())) {
        throw new AppError('请选择本人商机和该客户已确认的外销 PI', 400);
      }
      if (!Number.isFinite(body.amountWithoutTax) || body.amountWithoutTax <= 0 || body.amount !== body.amountWithoutTax || body.taxRate !== 0) {
        throw new AppError('请按 PI 原币填写本单未税金额', 400);
      }
      data = { salesType: 'EXTERNAL', customerId: body.customerId, opportunityId: body.opportunityId, piId: body.piId,
        amount: body.amountWithoutTax, amountWithoutTax: body.amountWithoutTax, taxRate: 0, status: 'pending', orderDate: toDate(body.orderDate) };
    } else {
      const _cust = await prisma.customer.findUnique({ where: { id: body.customerId } });
      data.salesType = _cust?.salesType ?? 'INTERNAL';

      // 闭环校验：合同/PI 确认后才可建订单（D1 状态机）
      if (data.salesType === 'INTERNAL') {
        if (!body.contractId) {
          throw new AppError('内销订单必须关联一份已确认的内销商务合同(contractId)', 400);
        }
        const contract = await prisma.contract.findUnique({ where: { id: body.contractId } });
        assertContractConfirmed(contract);
        if (contract?.customerId !== body.customerId) {
          throw new AppError('内销合同与订单客户不一致', 400);
        }
      } else if (data.salesType === 'EXTERNAL') {
        if (!body.piId) {
          throw new AppError('外销订单必须关联一份已确认的外销 PI(piId)', 400);
        }
        const pi = await prisma.pi.findUnique({ where: { id: body.piId } });
        assertPiConfirmed(pi);
        if (pi?.customerId !== body.customerId) {
          throw new AppError('外销 PI 与订单客户不一致', 400);
        }
        if (!piCurrencyCode(pi.currency)) throw new AppError('已确认 PI 的币种待核，不能按原币建单', 409);
      }
    }

    // 订单编号后端统一生成：前端未传(留空)则自动编码 OR+year+6位；用户显式手填则保留
    const submission = seller ? exportSubmission(seller.id, body.submissionId, data) : null;
    if (!seller && !data.orderCode) {
      data.orderCode = await nextOrderNumber();
    }

    const insertOrder = (client: Pick<PrismaClient, 'order'>) => client.order.create({
      data,
      include: {
        customer: { select: { id: true, companyName: true, country: true } },
        salesOwner: { select: { id: true, name: true } },
      },
    });

    let sourceName: string | undefined;
    const result = await prisma.$transaction(async transaction => {
      if (seller && submission) {
        const source = await transaction.opportunity.findFirst({
          where: { ...ownedExportSource(seller.id, data.opportunityId), customerId: data.customerId }, select: { name: true },
        });
        if (!source) throw new AppError('本人可交接的商机不存在', 404);
        const receipt = await readExportReceipt(transaction, submission);
        if (receipt) return { receipt };
        const invoice = await transaction.pi.findFirst({ where: { id: data.piId, customerId: data.customerId, salesType: 'EXTERNAL', status: 'CONFIRMED' },
          select: { currency: true } });
        if (!invoice || !piCurrencyCode(invoice.currency)) throw new AppError('请选择该客户已确认且原币明确的 PI', 400);
        sourceName = source.name;
        data.orderCode = await nextOrderNumber(transaction);
      }
      if (data.salesType === 'INTERNAL' && data.opportunityId) {
        const source = await transaction.opportunity.findUnique({
          where: { id: data.opportunityId },
          select: { customerId: true, name: true },
        });
        if (!source) throw new AppError('来源商机不存在', 404);
        if (source.customerId !== data.customerId) throw new AppError('来源商机与订单客户不一致', 400);
        sourceName = source.name;
      }
      const created = await insertOrder(transaction);
      if (submission) await recordExportReceipt(transaction, submission, created);
      await captureOrderConfirmation(transaction, created, null, req.user?.id);
      return { order: created };
    });

    if (result.receipt) return res.status(200).json({ code: 0, message: '已接收，返回首次建单回执', data: result.receipt });
    const order = result.order;
    // P0-2 修复：商机→订单交接留痕（结构化关联已落库 order.opportunityId）
    // 仅当由商机转入（opportunityId 存在）时写审计+跟进；失败不阻断主流程
    if (order.opportunityId) {
      try {
        await createAuditLog({
          userId: req.user?.id ?? null,
          action: 'WRITE',
          entity: 'orders',
          entityId: order.id,
          salesType: order.salesType ?? null,
          result: 'SUCCESS',
          detail: {
            handoffFromOpportunity: true,
            opportunityId: order.opportunityId,
            customerId: order.customerId,
            orderCode: order.orderCode,
          },
          traceId: req.traceId ?? null,
        });
        const opportunityName = sourceName ?? (await prisma.opportunity.findUnique({
          where: { id: order.opportunityId },
          select: { name: true },
        }))?.name;
        await prisma.followUp.create({
          data: {
            customerId: order.customerId,
            userId: order.salesOwnerId ?? req.user?.id ?? null,
            method: 'SYSTEM',
            content: `【系统交接】订单「${order.orderCode}」由商机「${opportunityName || order.opportunityId}」转入。`,
            operator: req.user?.name ?? null,
            followedAt: new Date(),
          },
        });
      } catch (e) {
        console.warn('交接留痕失败(不阻断订单创建):', e);
      }
    }

    res.status(201).json({ code: 0, message: '创建成功', data: order });
  } catch (error) {
    next(error);
  }
};

export const updateOrder = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (req.user?.role === 'EXTERNAL_LEAD') throw new AppError('外销主管不可整单编辑，请使用首次确认', 403);
    if (req.user?.role === 'EXTERNAL_SALES') throw new AppError('外销销售不能编辑或确认订单', 403);
    const { id } = req.params;
    const body = req.body || {};
    const order = await prisma.$transaction(async tx => {
      const existing = await tx.order.findUnique({ where: { id } });
      if (!existing) throw new AppError('订单不存在', 404);
      const data = buildOrderData(body, true);
      const customer = await tx.customer.findUnique({ where: { id: existing.customerId } });
      data.salesType = customer?.salesType ?? existing.salesType ?? 'INTERNAL';
      const updated = await tx.order.update({
        where: { id }, data,
        include: { customer: { select: { id: true, companyName: true, country: true } }, salesOwner: { select: { id: true, name: true } } },
      });
      await captureOrderConfirmation(tx, updated, existing.status, req.user?.id);
      return updated;
    });
    res.json({ code: 0, message: '更新成功', data: order });
  } catch (error) {
    next(error);
  }
};

export const firstConfirm = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!['EXTERNAL_LEAD', 'ADMIN'].includes(req.user?.role ?? '')) throw new AppError('仅外销主管或直属管理员可使用团队首次确认入口', 403);
    if (Object.keys(req.body ?? {}).length) throw new AppError('首次确认不接受订单修改字段', 400);
    res.json({ code: 0, data: await firstConfirmTeamOrder(req.user, req.params.id) });
  } catch (error) { next(error); }
};
