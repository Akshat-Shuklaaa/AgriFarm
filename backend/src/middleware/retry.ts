import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db';
import type { AuthenticatedRequest } from './auth';
import { sendError } from '../utils/response';

// Runs after permission checks and the organization write lock. Only financial
// and stock operations opt in. Never persist authentication request bodies.
export async function protectRetry(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const key = req.get('Idempotency-Key');
  if (key === undefined || !['POST', 'PATCH'].includes(req.method)) return next();
  if (!z.string().uuid().safeParse(key).success)
    return sendError(res, 'Use a UUID as the retry key', 400);
  const { org, client } = db();
  const args = [
    org,
    req.user!.id,
    key,
    req.method + ' ' + req.originalUrl,
    JSON.stringify(req.body ?? null),
  ];
  try {
    await client.query(
      "DELETE FROM write_receipts WHERE org=$1 AND created_at < now()-interval '24 hours'",
      [org],
    );
    const prior = (
      await client.query(
        `SELECT status,response,operation=$4 AND input=$5::jsonb AS matches
   FROM write_receipts WHERE org=$1 AND actor=$2 AND request_id=$3`,
        args,
      )
    ).rows[0];
    if (prior) {
      if (!prior.matches)
        return sendError(res, 'This retry key was already used for another request.', 409);
      res.locals.replayed = true;
      res.set('Idempotency-Replayed', 'true');
      return res.status(prior.status).json(prior.response);
    }
    res.locals.receipt = args;
    next();
  } catch (e) {
    next(e);
  }
}
