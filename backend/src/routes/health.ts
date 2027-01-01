import {pool} from '../db';
import { Router, Request, Response } from 'express';
import { redis } from '../config/redis';
import { sendSuccess, sendError } from '../utils/response';

const router = Router();

router.get('/', async (req: Request, res: Response) => {
  try {
    const ping = await redis.ping();
    await pool.query('SELECT id FROM organizations LIMIT 0');
    const uptimeSec = process.uptime();

    return sendSuccess(res, {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: `${Math.floor(uptimeSec)}s`,
      redis: {
        connected: ping === 'PONG',
        ping,
      },
    });
  } catch (error: any) {
    return sendError(res, 'Service unavailable', 503);
  }
});

export default router;
