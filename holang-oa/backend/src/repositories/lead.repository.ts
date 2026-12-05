import { Prisma, type Lead } from '@prisma/client';
import { prisma } from '../config/database';
import type { ServiceContext } from '../services/types';

type Reader = Pick<ServiceContext, 'scope' | 'userId'>;
type View = 'mine' | 'pool';

const domain = Prisma.sql`COALESCE(NULLIF(UPPER(TRIM(salesType)), ''), CASE TRIM(region)
  WHEN '国内' THEN 'INTERNAL' WHEN '国外' THEN 'EXTERNAL' END)`;
const owner = Prisma.sql`TRIM(COALESCE(assignedTo, ''), char(9,10,11,12,13,32,160,12288))`;

function visibility(reader: Reader, salesType?: string, view?: View) {
  const allowed = ['INTERNAL', 'EXTERNAL'].filter(value =>
    (reader.scope === 'ALL' || reader.scope === value) && (!salesType || value === salesType.toUpperCase()));
  if (!allowed.length) return Prisma.sql`1=0`;
  const assignment = view === 'mine' ? Prisma.sql`${owner} = ${reader.userId}`
    : view === 'pool' ? Prisma.sql`${owner} = ''` : Prisma.sql`${owner} IN ('', ${reader.userId})`;
  return Prisma.sql`${domain} IN (${Prisma.join(allowed)}) AND ${assignment}`;
}

const statuses: Record<string, string[]> = {
  '未联系': ['未联系', 'PENDING'], '跟进中': ['跟进中', 'CONTACTED', 'IN_PROGRESS'],
  '转客户': ['转客户', 'CONVERTED'], '无效': ['无效', 'INVALID'],
};

export async function listLeads(reader: Reader, filter: {
  view: View; salesType?: string; search?: string; status?: string; page: number; pageSize: number;
}) {
  const predicates = [visibility(reader, filter.salesType, filter.view)];
  const keyword = filter.search?.trim();
  if (keyword) {
    const fields = [Prisma.sql`code`, Prisma.sql`customerName`, Prisma.sql`contactName`, Prisma.sql`phone`, Prisma.sql`company`];
    predicates.push(Prisma.sql`(${Prisma.join(fields.map(field => Prisma.sql`instr(lower(${field}), lower(${keyword})) > 0`), ' OR ')})`);
  }
  if (filter.status) {
    const values = Object.prototype.hasOwnProperty.call(statuses, filter.status) ? statuses[filter.status] : [filter.status];
    predicates.push(Prisma.sql`status IN (${Prisma.join(values)})`);
  }
  const where = Prisma.join(predicates, ' AND ');
  const [list, counts] = await Promise.all([
    prisma.$queryRaw<Lead[]>`SELECT * FROM leads WHERE ${where} ORDER BY createdAt DESC, id ASC
      LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
    prisma.$queryRaw<{ status: string; count: bigint }[]>`SELECT status, COUNT(*) AS count FROM leads WHERE ${where} GROUP BY status`,
  ]);
  const statusCounts = counts.map(row => ({ status: row.status, count: Number(row.count) }));
  const total = statusCounts.reduce((sum, row) => sum + row.count, 0);
  return { list, statusCounts, pagination: { page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize) } };
}

export async function readLead(reader: Reader, id: string, salesType?: string) {
  const rows = await prisma.$queryRaw<Lead[]>`SELECT * FROM leads WHERE id = ${id} AND ${visibility(reader, salesType)} LIMIT 1`;
  return rows[0] ?? null;
}
