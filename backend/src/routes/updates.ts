import { Request, Response, NextFunction } from 'express';
import { EventEmitter } from 'node:events';
import { pool } from '../db';
import { redis } from '../config/redis';
import { authService } from '../services/authService';
const changes = new EventEmitter().setMaxListeners(0);
const subscriber = redis.duplicate();
subscriber.on('error', () => console.error('Live updates unavailable'));
subscriber.on('message', (_, org) => changes.emit('org:' + org));
subscriber.subscribe('workspace:changed').catch(() => console.error('Live subscription unavailable'));
// Publish invalidations only. No records or identifiers are sent to the browser.
export async function updates(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.cookies.token;
    const session = token && (await authService.getSession(token));
    if (!session) return res.sendStatus(401);
    const current = async () =>
      (
        await pool.query(
          "SELECT org FROM accounts WHERE id=$1 AND version=$2 AND status='active' AND verified_at IS NOT NULL",
          [session.userId, session.version],
        )
      ).rows[0]?.org;
    const org = await current();
    if (!org) return res.sendStatus(401);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write(': connected\n\n');
    if (res.destroyed) return;
    const notify = () => res.write('data: refresh\n\n');
    changes.on('org:' + org, notify);
    const heartbeat = setInterval(async () => {
      try {
        if (!(await authService.getSession(token)) || (await current()) !== org) {
          res.end('data: expired\n\n');
          return;
        }
        res.write(': keepalive\n\n');
      } catch {
        res.end();
      }
    }, 25000);
    res.on('close', () => {
      clearInterval(heartbeat);
      changes.off('org:' + org, notify);
    });
  } catch (e) {
    next(e);
  }
}
