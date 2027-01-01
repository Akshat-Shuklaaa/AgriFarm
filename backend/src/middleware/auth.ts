import { Request, Response, NextFunction } from 'express';
import { redis } from '../config/redis';
import { context, pool } from '../db';
import { sendError } from '../utils/response';
import { authService, SafeUser } from '../services/authService';
import { Role, Resource, Action, hasPermission } from '../config/permissions';

export interface AuthenticatedRequest extends Request {
  user?: SafeUser & { sessionId: string };
  fullUser?: SafeUser;
}

// Business routes return JSON. Commit before sending success, including all
// relationship changes and the audit entry in the same transaction.
export async function authenticateSession(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = req.cookies?.token;
  if (!token) return sendError(res, 'Please sign in', 401);
  const write = !['GET', 'HEAD'].includes(req.method);
  try {
    const session = await authService.getSession(token);
    if (!session) return sendError(res, 'Session expired', 401);
    if (write && req.headers['x-csrf-token'] !== session.csrfToken)
      return sendError(res, 'Refresh your session', 403);
    const client = await pool.connect();
    let finished = false;
    async function finish(commit: boolean) {
      if (finished) return;
      finished = true;
      try {
        await client.query(commit ? 'COMMIT' : 'ROLLBACK');
        client.release();
      } catch (err) {
        client.release(true);
        throw err;
      }
    }
    // A disconnected request may still have asynchronous handlers in flight.
    // Destroy its connection so that those handlers cannot use another transaction.
    res.once('close', () => {
      if (!finished) {
        finished = true;
        client.release(true);
      }
    });
    if (res.destroyed) {
      client.release(true);
      return;
    }
    try {
      await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (write)
        await client.query(
          'SELECT id FROM organizations WHERE id=(SELECT org FROM accounts WHERE id=$1) FOR UPDATE',
          [session.userId],
        );
      const user = (
        await client.query(
          `SELECT a.id,org,a.name,email,role,status,created_at,updated_at,last_login,o.name AS organization
    FROM accounts a JOIN organizations o ON o.id=a.org WHERE a.id=$1 AND version=$2 AND status='active' AND verified_at IS NOT NULL`,
          [session.userId, session.version],
        )
      ).rows[0];
      if (!user) {
        await finish(false);
        return sendError(res, 'Session revoked', 401);
      }
      await client.query("SELECT set_config('agri.org',$1,true),set_config('agri.actor',$2,true)", [
        user.org,
        user.id,
      ]);
      await client.query('SET LOCAL ROLE agrifarm_workspace');
      req.user = { ...user, sessionId: token };
      req.fullUser = user;
      const json = res.json.bind(res);
      res.json = (payload) => {
        if (finished) return res;
        if (payload?.error === 'This record changed. Refresh before saving.') res.status(409);
        const ok = res.statusCode < 400;
        if (!ok && payload?.error?.includes('foreign key constraint'))
          payload = {
            success: false,
            error: 'Check linked records in this workspace.',
          };
        if (!ok && payload?.error?.includes('duplicate key'))
          payload = { success: false, error: 'That email or reference is already registered.' };
        async function respond() {
          if (ok && write && !res.locals.replayed) {
            if (res.locals.receipt) {
              await client.query(
                'INSERT INTO write_receipts(org,actor,request_id,operation,input,status,response) VALUES($1,$2,$3,$4,$5,$6,$7)',
                [...res.locals.receipt, res.statusCode, payload],
              );
            }
            const entityType = req.originalUrl.split('/')[2].split('?')[0];
            const event = {
              userId: user.id,
              username: user.name,
              userRole: user.role,
              action: entityType.toUpperCase() + '_' + req.method,
              entityType,
              entityId: req.params.id || payload.data?.id || '',
              details: { method: req.method },
            };
            await client.query('INSERT INTO events(org,body) VALUES($1,$2)', [user.org, event]);
            await client.query('UPDATE organizations SET revision=revision+1 WHERE id=$1', [user.org]);
          }
          await finish(ok);
          if (ok && write && !res.locals.replayed)
            void redis
              .publish('workspace:changed', user.org)
              .catch(() => console.error('Update not published'));
          if (!res.destroyed)
            json(res.statusCode >= 500 ? { success: false, error: 'Request failed' } : payload);
        }
        void respond().catch(async (err) => {
          console.error(err);
          await finish(false).catch(console.error);
          if (!res.destroyed) {
            res.status(500);
            json({ success: false, error: 'Request failed' });
          }
        });
        return res;
      };
      context.run({ org: user.org, client, expected: req.get('X-Record-Version') }, next);
    } catch (err) {
      await finish(false);
      throw err;
    }
  } catch (err) {
    next(err);
  }
}
export const requireRole =
  (roles: Role[]) => (req: AuthenticatedRequest, res: Response, next: NextFunction) =>
    req.user && roles.includes(req.user.role) ? next() : sendError(res, 'Access denied', 403);
export const authorizeEntity =
  (resource: Resource) => (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const action: Action =
      req.method === 'POST'
        ? 'create'
        : req.method === 'DELETE'
          ? 'delete'
          : ['PUT', 'PATCH'].includes(req.method)
            ? 'update'
            : 'read';
    return req.user && hasPermission(req.user.role, resource, action)
      ? next()
      : sendError(res, 'Access denied', 403);
  };
