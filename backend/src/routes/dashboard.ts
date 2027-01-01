import { AuthenticatedRequest } from '../middleware/auth';
import { Router, Request, Response } from 'express';
import { dashboardService } from '../services/dashboardService';
import { sendSuccess, sendError } from '../utils/response';

const router = Router();

router.get('/stats', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const stats = await dashboardService.getStats(req.user!.role);
    return sendSuccess(res, stats);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

export default router;
