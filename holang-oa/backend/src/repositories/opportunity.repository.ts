// ============================================================
// Opportunity Repository —— 批次1-A (D3 从0激活 / D2 公海)
// Repository 层独占 Prisma 写权限（门禁规则2）。
// ============================================================
import { prisma } from '../config/database';
import { Prisma } from '@prisma/client';

export interface CreateOpportunityInput {
  name: string;
  customerId: string;
  productId?: string | null;
  productIntentIds?: string[];
  expectedAmount: number;
  expectedCloseDate?: Date | null;
  stage?: string;
  description?: string | null;
  competitorInfo?: string | null;
  winProbability: number;
  salesType: string;
  salesOwnerId: string;
  customerContactId?: string | null;
}

export interface OpportunityFilter {
  mineForUserId?: string;
  search?: string;
  stage?: string;
  customerId?: string;
  salesOwnerId?: string;
  salesType?: string;
  poolOnly?: boolean;
  ownerId?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  skip?: number;
  take?: number;
}

export async function createOpportunity(data: CreateOpportunityInput) {
  return prisma.opportunity.create({
    data: {
      name: data.name,
      customerId: data.customerId,
      productId: data.productId ?? null,
      expectedAmount: data.expectedAmount,
      expectedCloseDate: data.expectedCloseDate ?? null,
      stage: data.stage ?? 'INITIAL_CONTACT',
      description: data.description ?? null,
      competitorInfo: data.competitorInfo ?? null,
      winProbability: data.winProbability,
      salesType: data.salesType,
      salesOwnerId: data.salesOwnerId,
      customerContactId: data.customerContactId ?? null,
      inPublicPool: false,
      ownerId: data.salesOwnerId,
      productIntents: data.productIntentIds?.length
        ? {
            create: uniqueIds(data.productIntentIds).map((productId, index) => ({
              productId,
              sortOrder: index,
            })),
          }
        : undefined,
    },
    include: {
      customer: { select: { id: true, companyName: true } },
      product: { select: { id: true, name: true, model: true } },
      productIntents: {
        orderBy: { sortOrder: 'asc' },
        include: { product: { select: { id: true, name: true, model: true, spec: true, unitPrice: true } } },
      },
      salesOwner: { select: { id: true, name: true } },
    },
  });
}

function uniqueIds(ids: string[]): string[] {
  return Array.from(new Set(ids.filter(Boolean)));
}

export async function findOpportunityById(id: string) {
  return prisma.opportunity.findUnique({
    where: { id },
    include: {
      customer: true,
      product: true,
      productIntents: {
        orderBy: { sortOrder: 'asc' },
        include: { product: { select: { id: true, name: true, model: true, spec: true, unitPrice: true } } },
      },
      salesOwner: { select: { id: true, name: true } },
    },
  });
}

export function opportunityOwnerWhere(ownerId: string | null): Prisma.OpportunityWhereInput {
  if (ownerId === null) return { ownerId: null, salesOwnerId: null };
  return { OR: [{ ownerId }, { ownerId: null, salesOwnerId: ownerId }] };
}

export async function findOpportunities(filter: OpportunityFilter) {
  const where: Record<string, unknown> = {};
  if (filter.search) {
    where.OR = [
      { name: { contains: filter.search } },
      { customer: { companyName: { contains: filter.search } } },
    ];
  }
  if (filter.stage) where.stage = filter.stage;
  if (filter.customerId) where.customerId = filter.customerId;
  if (filter.salesType) where.salesType = filter.salesType.toUpperCase();
  if (filter.salesOwnerId) where.salesOwnerId = filter.salesOwnerId;
  if (filter.ownerId) where.ownerId = filter.ownerId;
  if (filter.mineForUserId !== undefined) {
    where.AND = opportunityOwnerWhere(filter.mineForUserId);
  } else if (filter.poolOnly) {
    where.AND = opportunityOwnerWhere(null);
  }

  const [list, total] = await Promise.all([
    prisma.opportunity.findMany({
      where,
      include: {
        customer: { select: { id: true, companyName: true, status: true } },
        product: { select: { id: true, name: true, model: true } },
        productIntents: {
          orderBy: { sortOrder: 'asc' },
          include: { product: { select: { id: true, name: true, model: true, spec: true, unitPrice: true } } },
        },
        salesOwner: { select: { id: true, name: true } },
      },
      orderBy: { [filter.sortBy ?? 'createdAt']: filter.sortOrder ?? 'desc' },
      skip: filter.skip ?? 0,
      take: filter.take ?? 20,
    }),
    prisma.opportunity.count({ where }),
  ]);
  return { list: list.map(row => ({ ...row, inPublicPool: row.ownerId === null && row.salesOwnerId === null })), total };
}

export async function updateOpportunity(
  id: string,
  data: {
    name?: string;
    customerId?: string;
    productId?: string | null;
    productIntentIds?: string[];
    expectedAmount?: number;
    expectedCloseDate?: Date | null;
    stage?: string;
    description?: string | null;
    competitorInfo?: string | null;
    winProbability?: number;
    customerContactId?: string | null;
  }
) {
  const { productIntentIds, ...opportunityData } = data;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.opportunity.update({
      where: { id },
      data: opportunityData,
    });

    if (productIntentIds !== undefined) {
      await tx.opportunityProductIntent.deleteMany({ where: { opportunityId: id } });
      const ids = uniqueIds(productIntentIds);
      if (ids.length) {
        await tx.opportunityProductIntent.createMany({
          data: ids.map((productId, index) => ({ opportunityId: id, productId, sortOrder: index })),
        });
      }
    }

    return tx.opportunity.findUniqueOrThrow({
      where: { id: updated.id },
      include: {
        customer: { select: { id: true, companyName: true } },
        product: { select: { id: true, name: true } },
        productIntents: {
          orderBy: { sortOrder: 'asc' },
          include: { product: { select: { id: true, name: true, model: true, spec: true, unitPrice: true } } },
        },
        salesOwner: { select: { id: true, name: true } },
      },
    });
  });
}

export async function removeOpportunity(id: string) {
  return prisma.opportunity.delete({ where: { id } });
}

export async function changeOpportunityOwner(id: string, salesType: string | null, previous: string | null, next: string | null) {
  try {
    return await prisma.opportunity.update({
      where: { id, salesType, AND: opportunityOwnerWhere(previous) },
      data: { inPublicPool: next === null, ownerId: next, salesOwnerId: next },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null;
    throw error;
  }
}

/** 商机漏斗（D3 辅助） */
export async function groupByStage(where: Record<string, unknown>) {
  return prisma.opportunity.groupBy({
    by: ['stage'],
    where,
    _count: { stage: true },
    _sum: { expectedAmount: true },
  });
}
