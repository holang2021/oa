import { Prisma, type Order } from '@prisma/client';
import { prisma } from '../config/database';
import { ORDER_CONFIRMATION, recordFirstOrderConfirmation } from '../repositories/audit-log.repository';
import { orderNetAmount } from './order-net';
import { orderPiCurrencies, piCurrencyCode } from './order-pi-currency';
import type { SalesType } from '../constants/roles';

export async function captureOrderConfirmation(tx: Prisma.TransactionClient, order: Order, previous: string | null, actor?: string) {
  if (order.status.toUpperCase() !== 'CONFIRMED' || (previous !== null && !['DRAFT', 'PENDING'].includes(previous.toUpperCase()))) return;
  const source = !order.salesOwnerId && order.opportunityId ? await tx.opportunity.findFirst({
    where: { id: order.opportunityId, customerId: order.customerId, salesType: order.salesType },
    select: { ownerId: true, salesOwnerId: true },
  }) : null;
  const currency = order.salesType === 'INTERNAL' ? 'CNY' : (await orderPiCurrencies(tx, [order])).get(order.id) ?? null;
  await recordFirstOrderConfirmation(tx, order.id, actor, order.salesType, {
    salesOwnerId: order.salesOwnerId ?? source?.ownerId ?? source?.salesOwnerId ?? null, netAmount: orderNetAmount(order), currency,
  });
}

const beijingOffset = 8 * 60 * 60 * 1000;

export function confirmationMonth(now: Date) {
  const local = new Date(now.getTime() + beijingOffset);
  const year = local.getUTCFullYear(), month = local.getUTCMonth() + 1;
  return { year, month, start: new Date(Date.UTC(year, month - 1) - beijingOffset), end: new Date(Date.UTC(year, month) - beijingOffset) };
}

export function confirmationWindow(period: 'week' | 'month' | 'quarter', now: Date) {
  if (period === 'month') return confirmationMonth(now);
  if (period === 'week') return { start: new Date(now.getTime() - 7 * 86400000), end: now };
  const local = new Date(now.getTime() + beijingOffset);
  const day = local.getUTCDate();
  local.setUTCMonth(local.getUTCMonth() - 3, 1);
  const lastDay = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
  local.setUTCDate(Math.min(day, lastDay));
  return { start: new Date(local.getTime() - beijingOffset), end: now };
}

type OwnerTotals = Map<string, { amount: Prisma.Decimal; count: number }>;

async function confirmationTotals(start: Date, end: Date, salesType?: string | null, userId?: string) {
  const totals = new Map<string, OwnerTotals>();
  let pendingReview = 0;
  const events = await prisma.auditLog.findMany({
    where: { entity: ORDER_CONFIRMATION, action: 'WRITE', result: 'SUCCESS', createdAt: { gte: start, lt: end },
      ...(userId !== undefined ? { detail: { contains: `"salesOwnerId":${JSON.stringify(userId)}` } } : {}),
      ...(salesType === 'INTERNAL' || salesType === 'EXTERNAL' ? { salesType } : {}) },
    select: { detail: true },
  });
  for (const event of events) {
    let fact: { salesOwnerId?: unknown; netAmount?: unknown; currency?: unknown } | null;
    try { fact = JSON.parse(event.detail ?? 'null'); } catch { fact = null; }
    const owner = fact?.salesOwnerId;
    if (userId !== undefined && owner !== userId) continue;
    const currency = typeof fact?.currency === 'string' ? piCurrencyCode(fact.currency) : null;
    if (typeof owner !== 'string' || !owner.trim() || typeof fact?.netAmount !== 'number' || !Number.isFinite(fact.netAmount) || fact.netAmount < 0 || !currency) {
      pendingReview++;
      continue;
    }
    const owners: OwnerTotals = totals.get(currency) ?? new Map();
    const previous = owners.get(owner);
    owners.set(owner, { amount: (previous?.amount ?? new Prisma.Decimal(0)).plus(fact.netAmount), count: (previous?.count ?? 0) + 1 });
    totals.set(currency, owners);
  }
  return { totals, pendingReview };
}

export async function confirmedSalesForUser(userId: string, start: Date, end: Date, salesType?: string | null) {
  const { totals, pendingReview } = await confirmationTotals(start, end, salesType, userId);
  const byCurrency = Object.fromEntries([...totals].map(([currency, owners]) => [currency, owners.get(userId)!.amount.toNumber()]));
  return { byCurrency, pendingReview };
}

export async function confirmedSalesRanking(start: Date, end: Date, salesType: SalesType, userId?: string) {
  if (salesType !== 'INTERNAL' && salesType !== 'EXTERNAL' && salesType !== 'ALL') return { groups: [], pendingReview: 0 };
  const { totals, pendingReview } = await confirmationTotals(start, end, salesType, userId);
  const ids = [...new Set([...totals.values()].flatMap(owners => [...owners.keys()]))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map(user => [user.id, user.name]));
  const groups = [...totals].sort(([left], [right]) => left.localeCompare(right)).map(([currency, owners]) => ({
    currency, rows: [...owners]
      .sort(([leftId, left], [rightId, right]) => right.amount.comparedTo(left.amount) || leftId.localeCompare(rightId))
      .map(([id, entry]) => ({ userId: id, userName: names.get(id) ?? '未知', confirmedOrderCount: entry.count, netAmount: entry.amount.toNumber() })),
  }));
  return { groups, pendingReview };
}
