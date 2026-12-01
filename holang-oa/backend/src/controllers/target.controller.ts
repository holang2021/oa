import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { TargetPeriod } from '../constants/enums';
import { z } from 'zod';
import { confirmationMonth, confirmedSalesForUser } from '../services/confirmed-sales.service';
import { AuthRequest } from '../middleware/auth';
import { isSalesOnlyRole, resolveRole } from '../constants/roles';

const prisma = new PrismaClient();

const createTargetSchema = z.object({
  userId: z.string().min(1, '用户ID不能为空'),
  period: z.string(),
  year: z.number().min(2024, '年份无效'),
  periodValue: z.number().min(1).max(12),
  targetAmount: z.number().min(0, '目标金额不能为负数'),
});

/**
 * Get all targets
 */
export const getTargets = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { userId, period, year } = req.query as any;

    const where: any = {};

    if (userId) {
      where.userId = userId;
    } else if (isSalesOnlyRole(resolveRole(req.user?.role))) {
      where.userId = req.user.id;
    }

    if (period) where.period = period;
    if (year) where.year = parseInt(year);

    const targets = await prisma.salesTarget.findMany({
      where,
      include: { user: { select: { id: true, name: true } } },
      orderBy: [{ year: 'desc' }, { period: 'asc' }],
    });

    res.json({ code: 0, message: '获取成功', data: targets });
  } catch (error) {
    next(error);
  }
};

/**
 * Get target by ID
 */
export const getTargetById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;

    const target = await prisma.salesTarget.findUnique({
      where: { id },
      include: { user: { select: { id: true, name: true } } },
    });

    if (!target) {
      return res.status(404).json({ code: 404, message: '目标不存在', data: null });
    }

    res.json({ code: 0, message: '获取成功', data: target });
  } catch (error) {
    next(error);
  }
};

/**
 * Create target
 */
export const createTarget = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const validated = createTargetSchema.parse(req.body);

    const target = await prisma.salesTarget.create({
      data: validated as any,
      include: { user: { select: { id: true, name: true } } },
    });

    res.status(201).json({ code: 0, message: '创建成功', data: target });
  } catch (error: any) {
    if (error.code === 'P2002') {
      return res.status(409).json({ code: 409, message: '该周期目标已存在', data: null });
    }
    next(error);
  }
};

/**
 * Update target
 */
export const updateTarget = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { targetAmount } = req.body;

    const target = await prisma.salesTarget.update({
      where: { id },
      data: { targetAmount },
      include: { user: { select: { id: true, name: true } } },
    });

    res.json({ code: 0, message: '更新成功', data: target });
  } catch (error) {
    next(error);
  }
};

/**
 * Delete target
 */
export const deleteTarget = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;

    await prisma.salesTarget.delete({ where: { id } });

    res.json({ code: 0, message: '删除成功', data: null });
  } catch (error) {
    next(error);
  }
};

/**
 * Get my current target
 */
export const getMyCurrentTarget = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ code: 401, message: '未认证', data: null });
    }

    const { year, month, start, end } = confirmationMonth(new Date());

    const target = await prisma.salesTarget.findFirst({
      where: {
        userId: req.user.id,
        period: TargetPeriod.MONTHLY,
        year,
        periodValue: month,
      },
    });

    const { byCurrency, pendingReview } = await confirmedSalesForUser(req.user.id, start, end, req.user.salesType);
    const currencies = Object.keys(byCurrency);
    const currency = currencies.length === 1 ? currencies[0] : req.user.salesType === 'INTERNAL' && !currencies.length ? 'CNY' : null;
    const actualAmount = currency && !pendingReview ? byCurrency[currency] ?? 0 : null;

    res.json({
      code: 0,
      message: '获取成功',
      data: {
        target,
        actualAmount,
        currency, actualByCurrency: byCurrency, bonusBaseByCurrency: byCurrency, pendingReview,
        basis: 'CONFIRMED_ORDER_NET', coverage: 'RECORDED_CONFIRMATIONS_ONLY',
        progress: target && target.targetAmount > 0 && req.user.salesType === 'INTERNAL' && currency === 'CNY' && actualAmount !== null
          ? actualAmount / target.targetAmount * 100 : null,
      },
    });
  } catch (error) {
    next(error);
  }
};
