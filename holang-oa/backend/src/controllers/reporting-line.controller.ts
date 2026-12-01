import type { Response, NextFunction } from 'express';
import type { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { readReportingLine, saveReportingLine } from '../services/reporting-line.service';
import { z } from 'zod';

const edit = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('FOLLOW_WECOM') }).strict(),
  z.object({ mode: z.literal('OA_OVERRIDE'), managerId: z.string().min(1).nullable() }).strict(),
]);

export async function readLine(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (req.user?.role !== 'ADMIN') throw new AppError('仅管理员可维护汇报关系', 403);
    res.json({ code: 0, data: await readReportingLine(req.params.id) });
  } catch (error) { next(error); }
}

export async function updateLine(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (req.user?.role !== 'ADMIN') throw new AppError('仅管理员可维护汇报关系', 403);
    const input = edit.parse(req.body);
    const change = input.mode === 'OA_OVERRIDE' ? { mode: 'OA_OVERRIDE' as const, managerId: input.managerId } : { mode: 'FOLLOW_WECOM' as const };
    res.json({ code: 0, data: await saveReportingLine(req.user, req.params.id, change) });
  } catch (error) { next(error); }
}
