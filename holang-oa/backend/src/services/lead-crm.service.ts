import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { AppError } from '../middleware/errorHandler';
import { firstConfirmOwnerIds, leadOwnerIds } from './reporting-line.service';
import { customerOwnerWhere } from '../repositories/customer.repository';
import { captureOrderConfirmation } from './confirmed-sales.service';
import { orderNetAmount } from './order-net';
import { orderPiCurrencies } from './order-pi-currency';

type Actor = { id: string; role: string };
type Tx = Prisma.TransactionClient;
const missing = () => new AppError('团队记录不存在或不可访问', 404);

async function orderIds(tx: Tx, actor: Actor, id?: string, confirmation = false) {
  const owners = await (confirmation ? firstConfirmOwnerIds(tx, actor) : leadOwnerIds(tx, actor));
  if (!owners.length) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT o.id FROM orders o
    JOIN customers c ON c.id=o.customerId AND c.salesType='EXTERNAL'
    LEFT JOIN opportunities s ON s.id=o.opportunityId AND s.customerId=o.customerId AND s.salesType='EXTERNAL' AND s.in_public_pool=false
    WHERE o.salesType='EXTERNAL' ${id ? Prisma.sql`AND o.id=${id}` : Prisma.empty} AND
    ((o.opportunityId IS NULL AND o.salesOwnerId IN (${Prisma.join(owners)})) OR
     (COALESCE(s.owner_id,s.salesOwnerId) IN (${Prisma.join(owners)}) AND
      (o.salesOwnerId IS NULL OR o.salesOwnerId=COALESCE(s.owner_id,s.salesOwnerId))))`;
  return rows.map(row => row.id);
}

const pageArgs = (query: Record<string, unknown>) => {
  const page = Math.max(1, Math.min(1000000, Math.floor(Number(query.page) || 1)));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(query.pageSize) || 25)));
  return { page, pageSize, skip: (page - 1) * pageSize };
};

export async function leadOrders(actor: Actor, query: Record<string, unknown>, id?: string) {
  return prisma.$transaction(async tx => {
    const ids = await orderIds(tx, actor, id);
    const where: Prisma.OrderWhereInput = { id: { in: ids } };
    if (typeof query.customerId === 'string' && query.customerId) where.customerId = query.customerId;
    const { page, pageSize, skip } = pageArgs(query);
    const [total, orders] = await Promise.all([tx.order.count({ where }), tx.order.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip, take: pageSize, include: { customer: { select: { id: true, companyName: true } }, ...(id ? { items: true } : {}) } })]);
    const currencies = await orderPiCurrencies(tx, orders);
    const list = orders.map(order => ({ ...order, piCurrency: currencies.get(order.id) ?? null, salesNetAmount: orderNetAmount(order) }));
    if (id && !list.length) throw missing();
    return { list, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
  });
}

export async function leadCustomers(actor: Actor, query: Record<string, unknown>, id?: string) {
  return prisma.$transaction(async tx => {
    const team = await leadOwnerIds(tx, actor);
    const owners = query.view === 'mine' ? team.filter(owner => owner === actor.id) : team;
    const where: Prisma.CustomerWhereInput = { id, salesType: 'EXTERNAL', ...customerOwnerWhere(owners) };
    const { page, pageSize, skip } = pageArgs(query);
    const [total, list] = await Promise.all([tx.customer.count({ where }), tx.customer.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip, take: pageSize, include: { contacts: !!id, salesOwner: { select: { id: true, name: true } } } })]);
    if (id && !list.length) throw missing();
    return { list, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
  });
}

export async function firstConfirmTeamOrder(actor: Actor, id: string) {
  return prisma.$transaction(async tx => {
    if (!(await orderIds(tx, actor, id, true)).includes(id)) throw missing();
    const order = await tx.order.findUniqueOrThrow({ where: { id } });
    if (order.status.toUpperCase() !== 'PENDING') throw new AppError('仅待确认订单可首次确认', 409);
    const currency = (await orderPiCurrencies(tx, [order])).get(id);
    const net = orderNetAmount(order);
    if (!currency || net === null) throw new AppError('请先核实同客户的已确认 PI、原币及未税金额', 409);
    const prior = await tx.auditLog.findFirst({ where: { entity: 'order_confirmation', entityId: id }, select: { id: true } });
    if (prior) throw new AppError('已有首次确认记录', 409);
    const updated = await tx.order.updateMany({ where: { id, status: order.status }, data: { status: 'confirmed' } });
    if (updated.count !== 1) throw new AppError('订单状态已变化，请刷新', 409);
    await captureOrderConfirmation(tx, { ...order, status: 'confirmed' }, order.status, actor.id);
    return { id, orderCode: order.orderCode, status: 'confirmed', currency, net };
  });
}
