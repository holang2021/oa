import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { piReadScope } from '../services/pi.service';
import { createAuditLog } from './audit-log.repository';
import type { ServiceContext } from '../services/types';

const str = z.string().max(16000);
const num = z.number().finite().nonnegative();
const item = z.object({ productCode: str, hsCode: str, name: str, spec: str, qty: num, unit: str,
  price: num, amount: num, package: str, nw: num, gw: num });
export const exportDoc = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), kind: z.enum(['CI','PL']), code: str,
  customerId: z.string().min(1).max(200), customerName: str, sourcePiId: str, sourcePiNo: str,
  buyerName: str, buyerAddress: str, buyerAttn: str, buyerTel: str, buyerEmail: str, buyerEin: str,
  docDate: str, countryOfOrigin: str, currency: str, items: z.array(item).min(1).max(100),
  totalAmount: num, amountInWords: str, transactionMethod: str, paymentTerm: str, deliveryDate: str,
  remarks: str, totalPackages: str, totalNW: num, totalGW: num, grossWeight: str, netWeight: str,
  measurement: str, netDimension: str, crateDimension: str, packingNote: str,
  status: z.enum(['DRAFT','ISSUED','CANCELLED']), createdAt: str, updatedAt: str, revision: z.number().int().optional(),
}).strict();
type Doc = z.infer<typeof exportDoc>;
type Db = Prisma.TransactionClient;
const missing = () => new AppError('单据不存在或无权访问', 404);

function audit(db: Db, ctx: ServiceContext, id: string, op: string) {
  return createAuditLog({ userId: ctx.userId, action: 'WRITE', entity: 'export_docs', entityId: id,
    salesType: 'EXTERNAL', detail: { op }, traceId: ctx.traceId ?? null }, db);
}

export async function readDocs(db: Db, ctx: ServiceContext, id?: string) {
  const scope = await piReadScope(db, ctx);
  const customers = await db.customer.findMany({ where: scope.customer, select: { id: true } });
  const ids = JSON.stringify(customers.map(row => row.id));
  const rows = await db.$queryRaw<{ payload: string }[]>`SELECT payload FROM export_docs
    WHERE customer_id IN (SELECT value FROM json_each(${ids}))
    AND (${id ?? null} IS NULL OR id = ${id ?? null}) ORDER BY seq DESC`;
  if (id !== undefined && !rows.length) throw missing();
  return rows.map(row => exportDoc.parse(JSON.parse(row.payload)));
}

export async function writeDoc(db: Db, ctx: ServiceContext, input: unknown, id?: string) {
  if (!['ADMIN','EXTERNAL_SALES','EXTERNAL_LEAD'].includes(ctx.role)) throw new AppError('无权写入', 403);
  const doc = exportDoc.parse(input);
  const old = id === undefined ? undefined : (await readDocs(db, ctx, id))[0];
  if (old && (doc.id !== id || doc.kind !== old.kind || doc.customerId !== old.customerId))
    throw new AppError('不能变更单据标识、类型或归属客户', 400);
  if (old && (old.status === 'ISSUED' || old.revision !== doc.revision))
    throw new AppError('单据已签发或版本已变化，请重新打开', 409);
  const scope = await piReadScope(db, ctx);
  if (!await db.customer.findFirst({ where: { AND: [scope.customer, { id: doc.customerId }] }, select: { id: true } }))
    throw missing();
  if (doc.sourcePiId) {
    const pi = await db.pi.findFirst({ where: { ...scope, id: doc.sourcePiId, customerId: doc.customerId }, select: { piNo: true } });
    if (!pi) throw missing();
    doc.sourcePiNo = pi.piNo ?? '';
  } else doc.sourcePiNo = '';
  const now = new Date().toISOString();
  const saved: Doc = { ...doc, code: old?.code ?? '', createdAt: old?.createdAt ?? now, updatedAt: now,
    revision: (old?.revision ?? 0) + 1 };
  if (!old) {
    const inserted = await db.$executeRaw`INSERT INTO export_docs(id,customer_id,kind,created_by_id,payload)
      VALUES (${doc.id},${doc.customerId},${doc.kind},${ctx.userId},'') ON CONFLICT(id) DO NOTHING`;
    if (!inserted) throw new AppError('单据标识已存在，请刷新列表核对', 409);
    const [row] = await db.$queryRaw<{ seq: bigint }[]>`SELECT seq FROM export_docs WHERE id=${doc.id}`;
    saved.code = `${doc.kind}-${now.slice(0,4)}-${String(row.seq).padStart(3,'0')}`;
  }
  await db.$executeRaw`UPDATE export_docs SET payload=${JSON.stringify(saved)} WHERE id=${doc.id}`;
  await audit(db, ctx, doc.id, old ? 'update' : 'create');
  return saved;
}

export async function removeDoc(db: Db, ctx: ServiceContext, id: string) {
  if (ctx.role !== 'ADMIN') throw new AppError('仅管理员可删除', 403);
  await readDocs(db, ctx, id);
  await db.$executeRaw`DELETE FROM export_docs WHERE id=${id}`;
  await audit(db, ctx, id, 'delete');
  return { id };
}
