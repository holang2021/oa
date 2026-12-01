import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { isLeadRole, resolveRole, ROLES } from '../constants/roles';
import { confirmationWindow, confirmedSalesRanking } from '../services/confirmed-sales.service';
import { AuthRequest } from '../middleware/auth';

const prisma = new PrismaClient();

/**
 * Get dashboard statistics
 */
export const getStats = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    const isManager = req.user?.role === 'MANAGER' || req.user?.role === 'ADMIN';

    // Build user filter
    const userFilter = isManager ? {} : { salesOwnerId: userId };

    // Get counts
    const [customerCount, opportunityCount, quoteCount, contractCount] = await Promise.all([
      prisma.customer.count({ where: isManager ? {} : { salesOwnerId: userId } }),
      prisma.opportunity.count({ where: { ...userFilter } }),
      prisma.quote.count({ where: isManager ? {} : { createdById: userId } }),
      prisma.contract.count({ where: isManager ? {} : { createdById: userId } }),
    ]);

    // Get customer status distribution
    const customerStatusDist = await prisma.customer.groupBy({
      by: ['status'],
      where: isManager ? {} : { salesOwnerId: userId },
      _count: { status: true },
    });

    // Get opportunity stage distribution
    const opportunityStageDist = await prisma.opportunity.groupBy({
      by: ['stage'],
      where: { ...userFilter },
      _count: { stage: true },
      _sum: { expectedAmount: true },
    });

    // Get recent customers
    const recentCustomers = await prisma.customer.findMany({
      where: isManager ? {} : { salesOwnerId: userId },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, companyName: true, status: true, createdAt: true },
    });

    // Get today's follow-ups
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const todayFollowUps = await prisma.followUp.count({
      where: {
        userId: userId,
        nextFollowUpAt: { gte: today, lt: tomorrow },
      },
    });

    res.json({
      code: 0,
      message: '获取成功',
      data: {
        counts: {
          customers: customerCount,
          opportunities: opportunityCount,
          quotes: quoteCount,
          contracts: contractCount,
          todayFollowUps,
        },
        customerStatusDist: customerStatusDist.map((item) => ({
          status: item.status,
          count: item._count.status,
        })),
        opportunityStageDist: opportunityStageDist.map((item) => ({
          stage: item.stage,
          count: item._count.stage,
          amount: item._sum.expectedAmount || 0,
        })),
        recentCustomers,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get sales ranking
 */
export const getSalesRanking = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) return res.status(401).json({ code: 401, message: '未认证', data: null });
    const requested = req.query.period;
    const period = requested === 'week' || requested === 'quarter' ? requested : 'month';
    const { start, end } = confirmationWindow(period, new Date());
    const role = resolveRole(req.user.role);
    const teamScope = isLeadRole(role) || role === ROLES.ADMIN || role === ROLES.FINANCE || role === ROLES.READONLY_AUDIT;
    const owner = teamScope ? undefined : req.user.id;
    const ranking = await confirmedSalesRanking(start, end, req.user.salesType, owner);
    res.json({
      code: 0,
      message: '获取成功',
      data: { basis: 'CONFIRMED_ORDER_NET', coverage: 'RECORDED_CONFIRMATIONS_ONLY', period, start, end, ...ranking },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get recent activities
 */
export const getRecentActivities = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    const isManager = req.user?.role === 'MANAGER' || req.user?.role === 'ADMIN';

    // Get recent follow-ups
    const recentFollowUps = await prisma.followUp.findMany({
      where: isManager ? {} : { userId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      include: {
        customer: { select: { id: true, companyName: true } },
        user: { select: { id: true, name: true } },
      },
    });

    // Format activities
    const activities = recentFollowUps.map((fu) => ({
      id: fu.id,
      type: 'followup',
      content: fu.content,
      customerName: fu.customer.companyName,
      userName: fu.user?.name || fu.operator || '未知',
      createdAt: fu.createdAt,
    }));

    res.json({
      code: 0,
      message: '获取成功',
      data: activities,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get pipeline summary
 */
export const getPipelineSummary = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    const isManager = req.user?.role === 'MANAGER' || req.user?.role === 'ADMIN';

    const where = isManager ? {} : { salesOwnerId: userId };

    // Get pipeline data by stage
    const pipeline = await prisma.opportunity.groupBy({
      by: ['stage'],
      where,
      _count: { id: true },
      _sum: { expectedAmount: true },
    });

    // Calculate weighted amount
    const stageProbability: Record<string, number> = {
      INITIAL_CONTACT: 10,
      REQUIREMENT_CONFIRMED: 25,
      QUOTING: 50,
      CONTRACT_NEGOTIATION: 75,
      WON: 100,
    };

    const result = pipeline.map((item) => ({
      stage: item.stage,
      count: item._count.id,
      amount: item._sum.expectedAmount || 0,
      weightedAmount: (item._sum.expectedAmount || 0) * ((stageProbability[item.stage] ?? 0) / 100),
    }));

    res.json({
      code: 0,
      message: '获取成功',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
