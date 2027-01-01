import { Router } from 'express';
import { z } from 'zod';
import { BaseRepository } from '../repositories/baseRepository';
import { validateBody, validateQuery } from '../middleware/validate';
import { paginationQuerySchema } from '../validation/schemas';
import { sendSuccess, sendError } from '../utils/response';
const name = z.string().trim().min(1).max(150);
export const expenseSchema = z.object({
  name,
  farm_id: name,
  date: z.string().date(),
  category: name,
  amount: z.coerce.number().finite().positive().multipleOf(0.01).transform(String),
});
export const taskSchema = z.object({
  name,
  worker_id: name,
  date: z.string().date(),
  status: z.enum(['Planned', 'Started', 'Done']),
});
export function operations(kind: 'task' | 'expense') {
  const repo = new BaseRepository(kind, kind + ':', kind + 's:index', kind + '_id');
  const schema = kind === 'task' ? taskSchema : expenseSchema;
  const router = Router();
  router.get('/', validateQuery(paginationQuerySchema), async (req, res, next) => {
    try {
      const { page, limit, sortOrder, sortBy, search } = req.query as any;
      const result = await repo.findAll({ page, limit, sortOrder, sortBy: sortBy || 'date', search });
      return sendSuccess(res, result.data, 200, { page, limit, total: result.total });
    } catch (e) {
      next(e);
    }
  });
  router.get('/:id', async (req, res, next) => {
    try {
      const item = await repo.findById(req.params.id);
      return item ? sendSuccess(res, item) : sendError(res, 'Record not found', 404);
    } catch (e) {
      next(e);
    }
  });
  router.post('/', validateBody(schema), async (req, res) => {
    try {
      return sendSuccess(res, await repo.create(req.body), 201);
    } catch {
      return sendError(res, 'Check the linked record', 400);
    }
  });
  router.put('/:id', validateBody(schema.partial()), async (req, res) => {
    try {
      const item = await repo.update(req.params.id, req.body);
      return item ? sendSuccess(res, item) : sendError(res, 'Record not found', 404);
    } catch {
      return sendError(res, 'Check the linked record', 400);
    }
  });
  router.delete('/:id', async (req, res, next) => {
    try {
      const result = await repo.delete(req.params.id);
      return result.success ? sendSuccess(res, result) : sendError(res, 'Record not found', 404);
    } catch (e) {
      next(e);
    }
  });
  return router;
}
