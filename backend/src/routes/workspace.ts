import { protectRetry } from '../middleware/retry';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db';
import { AuthenticatedRequest, requireRole, authorizeEntity } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { sendSuccess, sendError } from '../utils/response';
import { hasPermission } from '../config/permissions';
const router = Router();
router.patch(
  '/',
  requireRole(['admin']),
  validateBody(z.object({ name: z.string().trim().min(2).max(120) })),
  async (req, res, next) => {
    try {
      const { client, org } = db();
      await client.query('UPDATE organizations SET name=$1 WHERE id=$2', [req.body.name, org]);
      return sendSuccess(res, { name: req.body.name });
    } catch (e) {
      next(e);
    }
  },
);
router.get('/alerts', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { client, org } = db();
    const role = req.user!.role;
    const alerts = [];
    if (hasPermission(role, 'inventory', 'read')) {
      const rows = await client.query(
        `SELECT id,body FROM records WHERE org=$1 AND kind='inventory_item'
    AND (body->>'quantity')::numeric<=coalesce(nullif(body->>'reorder_level','')::numeric,10) ORDER BY (body->>'quantity')::numeric LIMIT 10`,
        [org],
      );
      for (const { id, body } of rows.rows)
        alerts.push({
          id: 'stock-' + id,
          title: 'Low stock',
          description: body.name + ' · ' + body.quantity + ' ' + body.unit + ' remaining',
        });
    }
    if (hasPermission(role, 'payments', 'read') && hasPermission(role, 'sales', 'read')) {
      const rows = await client.query(
        `SELECT s.id,(s.body->>'total_amount')::numeric-coalesce(sum((p.body->>'amount')::numeric),0) due
    FROM records s LEFT JOIN records p ON p.org=s.org AND p.kind='payment' AND p.body->>'sale_id'=s.id
    AND lower(p.body->>'payment_status') IN ('paid','completed')
    WHERE s.org=$1 AND s.kind='sale' AND lower(s.body->>'status')<>'cancelled'
    GROUP BY s.org,s.kind,s.id ORDER BY due DESC LIMIT 10`,
        [org],
      );
      for (const { id, due } of rows.rows)
        if (Number(due) > 0)
          alerts.push({
            id: 'invoice-' + id,
            title: 'Invoice #' + id,
            description: '₹' + due + ' outstanding',
          });
    }
    if (hasPermission(role, 'tasks', 'read')) {
      const rows = await client.query(
        "SELECT id,body FROM records WHERE org=$1 AND kind='task' AND body->>'status'<>'Done' AND (body->>'date')::date<=current_date ORDER BY body->>'date' LIMIT 10",
        [org],
      );
      for (const { id, body } of rows.rows)
        alerts.push({
          id: 'task-' + id,
          title: 'Task due · ' + body.date,
          description: body.name + ' · Worker #' + body.worker_id,
        });
    }
    return sendSuccess(res, alerts);
  } catch (e) {
    next(e);
  }
});
router.get('/stock/:id', authorizeEntity('inventory'), async (req, res, next) => {
  try {
    const { client, org } = db();
    const rows = await client.query(
      'SELECT delta,balance,reason,stamp FROM movements WHERE org=$1 AND item=$2 ORDER BY id DESC LIMIT 50',
      [org, req.params.id],
    );
    return sendSuccess(res, rows.rows);
  } catch (e) {
    next(e);
  }
});
router.patch(
  '/stock/:id',
  authorizeEntity('inventory'),
  protectRetry,
  validateBody(
    z.object({
      delta: z
        .number()
        .finite()
        .refine((v) => v !== 0),
      reason: z.string().trim().min(2).max(150),
    }),
  ),
  async (req, res, next) => {
    try {
      const { client, org } = db();
      await client.query("SELECT set_config('agri.reason',$1,true)", [req.body.reason]);
      const result = await client.query(
        `UPDATE records SET body=jsonb_set(body,'{_version}',to_jsonb(coalesce((body->>'_version')::int,1)+1))||jsonb_build_object('quantity',to_jsonb(((body->>'quantity')::numeric+$3::numeric)::text))
    WHERE org=$1 AND kind='inventory_item' AND id=$2 AND (body->>'quantity')::numeric+$3::numeric>=0 RETURNING body`,
        [org, req.params.id, req.body.delta],
      );
      if (!result.rowCount) return sendError(res, 'Item missing or insufficient stock', 409);
      return sendSuccess(res, result.rows[0].body);
    } catch (e) {
      next(e);
    }
  },
);
export default router;
