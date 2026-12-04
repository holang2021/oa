import { Router, type RequestHandler } from 'express';
import { authenticate, type AuthRequest } from '../middleware/auth';
import { enforceSalesTypeScope } from '../middleware/salesType';
import { prisma } from '../config/database';
import { success } from '../utils/response';
import { toServiceContext } from '../utils/ctx';
import { readDocs, writeDoc, removeDoc } from '../repositories/export-doc.repository';

const router = Router();
router.use(authenticate, enforceSalesTypeScope);
function action(run: (req: AuthRequest) => Promise<unknown>, status = 200): RequestHandler {
  return async (req, res, next) => {
    try { res.status(status).json(success(await run(req as AuthRequest), '成功', req.traceId ?? null)); }
    catch (err) { next(err); }
  };
}
router.get('/', action(req => prisma.$transaction(db => readDocs(db, toServiceContext(req)))));
router.get('/:id', action(req => prisma.$transaction(async db => (await readDocs(db, toServiceContext(req), req.params.id))[0])));
router.post('/', action(req => prisma.$transaction(db => writeDoc(db, toServiceContext(req), req.body)), 201));
router.put('/:id', action(req => prisma.$transaction(db => writeDoc(db, toServiceContext(req), req.body, req.params.id))));
router.delete('/:id', action(req => prisma.$transaction(db => removeDoc(db, toServiceContext(req), req.params.id))));
export default router;
