// ============================================================
// AuditLog Repository —— 批次0 地基 (对应 D2)
// 唯一允许写 audit_logs 表的地方（Repository 层）。
// 规则：所有写经本 Repository；批量写用 $transaction 包裹。
// ============================================================
import { prisma } from '../config/database';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AppError } from '../middleware/errorHandler';

export function exportSubmission(userId: string, token: unknown, order: {
  customerId: string; opportunityId: string; piId: string; amountWithoutTax: number; orderDate: Date | null;
}) {
  if (typeof token !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
    throw new AppError('该建单请求缺少有效提交编号，请使用新版外销建单页面', 400);
  }
  if (order.orderDate && !Number.isFinite(order.orderDate.getTime())) throw new AppError('下单日期无效', 400);
  const digest = (fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  return { id: 'export-order-submit:' + digest([userId, token.toLowerCase()]), userId,
    fingerprint: digest([order.customerId, order.opportunityId, order.piId, order.amountWithoutTax, order.orderDate]) };
}

export async function readExportReceipt(tx: Prisma.TransactionClient, submission: ReturnType<typeof exportSubmission>) {
  const row = await tx.auditLog.findUnique({ where: { id: submission.id }, select: { entityId: true, detail: true } });
  if (!row) return null;
  const detail = JSON.parse(row.detail ?? '{}');
  if (!row.entityId || detail.fingerprint !== submission.fingerprint) throw new AppError('同一提交编号的建单内容不一致，请核对原单', 409);
  return { id: row.entityId, orderCode: detail.orderCode, status: 'pending', replayed: true };
}

export async function recordExportReceipt(tx: Prisma.TransactionClient, submission: ReturnType<typeof exportSubmission>, order: { id: string; orderCode: string | null }) {
  await tx.auditLog.create({ data: { id: submission.id, userId: submission.userId, action: 'WRITE', entity: 'export_order_submission',
    entityId: order.id, salesType: 'EXTERNAL', detail: JSON.stringify({ fingerprint: submission.fingerprint, orderCode: order.orderCode }) } });
}

export const ORDER_CONFIRMATION = 'order_confirmation';
const confirmationId = (orderId: string) => `order-confirmation:${orderId}`;

export async function getOrderConfirmation(orderId: string) {
  const row = await prisma.auditLog.findUnique({ where: { id: confirmationId(orderId) }, select: { createdAt: true, detail: true } });
  if (!row) return null;
  const fact = JSON.parse(row.detail ?? '{}');
  return { at: row.createdAt, netAmount: fact.netAmount ?? null, currency: fact.currency ?? null, ownerKnown: !!fact.salesOwnerId };
}

export async function recordFirstOrderConfirmation(tx: Prisma.TransactionClient, orderId: string, actor: string | undefined,
  salesType: string | null, detail: { salesOwnerId: string | null; netAmount: number | null; currency: string | null }) {
  const id = confirmationId(orderId);
  await tx.auditLog.upsert({
    where: { id }, update: {},
    create: { id, userId: actor, action: 'WRITE', entity: ORDER_CONFIRMATION, entityId: orderId,
      result: 'SUCCESS', salesType, detail: JSON.stringify(detail) },
  });
}

export type AuditAction =
  | 'WRITE' // 写操作(增删改)
  | 'EXPORT' // 批量导出/下载
  | 'CUSTOMER_ACCESS' // 客户主数据访问(读)
  | 'POOL_OP' // 公海操作
  | 'LOGIN' // 登录
  | 'SYNC' // 企微/伙伴云同步
  | 'VIEW_SWITCH' // 身份/视图模式切换（用户↔管理员），配置层防误操作审计
  | 'OFFBOARDING' // 离职交接（客户/商机归属转移或退回公海），涉及资产权属变更，单独成类便于追溯
  | 'READONLY'; // 其他只读访问

export type AuditResult = 'SUCCESS' | 'DENIED' | 'FAIL';

export interface CreateAuditLogInput {
  userId?: string | null;
  action: AuditAction;
  entity?: string | null;
  entityId?: string | null;
  salesType?: string | null;
  result?: AuditResult;
  detail?: Record<string, unknown> | null;
  traceId?: string | null;
}

/**
 * 单条写入审计日志。
 * Repository 层独占写权限；调用方不碰 Prisma。
 */
export async function createAuditLog(input: CreateAuditLogInput, db: Pick<Prisma.TransactionClient, 'auditLog'> = prisma): Promise<void> {
  const detailJson = input.detail ? JSON.stringify(input.detail) : null;
  await db.auditLog.create({
    data: {
      userId: input.userId ?? null,
      action: input.action,
      entity: input.entity ?? null,
      entityId: input.entityId ?? null,
      salesType: input.salesType ?? null,
      result: input.result ?? 'SUCCESS',
      detail: detailJson,
      traceId: input.traceId ?? null,
    },
  });
}

/**
 * 批量写入（事务保证原子性）。
 * 用于一次请求触发多条审计（如同步批量角色变更）。
 */
export async function createAuditLogsBatch(inputs: CreateAuditLogInput[]): Promise<void> {
  if (inputs.length === 0) return;
  await prisma.$transaction(
    inputs.map((input) =>
      prisma.auditLog.create({
        data: {
          userId: input.userId ?? null,
          action: input.action,
          entity: input.entity ?? null,
          entityId: input.entityId ?? null,
          salesType: input.salesType ?? null,
          result: input.result ?? 'SUCCESS',
          detail: input.detail ? JSON.stringify(input.detail) : null,
          traceId: input.traceId ?? null,
        },
      })
    )
  );
}

/** 查询审计日志（供审计只读角色查看） */
export async function listAuditLogs(opts: {
  userId?: string;
  action?: string;
  entity?: string;
  limit?: number;
  offset?: number;
}) {
  const where: any = {};
  if (opts.userId) where.userId = opts.userId;
  if (opts.action) where.action = opts.action;
  if (opts.entity) where.entity = opts.entity;

  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: opts.limit ?? 50,
      skip: opts.offset ?? 0,
    }),
    prisma.auditLog.count({ where }),
  ]);

  return { rows, total };
}
