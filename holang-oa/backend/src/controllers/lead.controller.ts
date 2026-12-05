import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { toServiceContext } from '../utils/ctx';
import { listLeads, readLead } from '../repositories/lead.repository';

const querySchema = z.object({
  view: z.enum(['mine', 'pool']).default('mine'),
  salesType: z.enum(['INTERNAL', 'EXTERNAL']).optional(),
  page: z.coerce.number().int().min(1).max(10000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
  status: z.string().optional(),
});

export const getLeads = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { view, page, pageSize, salesType, search, status } = querySchema.parse(req.query);
    const data = await listLeads(toServiceContext(req), { view, page, pageSize, salesType, search, status });
    res.json({ code: 0, message: '获取成功', data });
  } catch (error) {
    next(error);
  }
};

export const getLeadById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { salesType } = querySchema.pick({ salesType: true }).parse(req.query);
    const lead = await readLead(toServiceContext(req), req.params.id, salesType);
    if (!lead) return res.status(404).json({ code: 404, message: '线索不存在', data: null });
    res.json({ code: 0, message: '获取成功', data: lead });
  } catch (error) {
    next(error);
  }
};
