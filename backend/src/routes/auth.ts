import { recover, redeem } from '../services/mail';
import { z } from 'zod';
import { Router, Request, Response, NextFunction } from 'express';
import { authService } from '../services/authService';
import { validateBody } from '../middleware/validate';
import { authLoginSchema } from '../validation/schemas';
import { authenticateSession, AuthenticatedRequest } from '../middleware/auth';
import { sendSuccess, sendError } from '../utils/response';
import { config } from '../config';

const router = Router();

/**
 * Helper to configure secure session cookie
 */
function setSessionCookie(res: Response, token: string) {
  const isProd = config.nodeEnv === 'production';
  res.cookie('token', token, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    path: '/',
  });
}

/**
 * POST /api/auth/login
 * Brute-force protected user login with Redis session generation.
 */
router.post(
  '/login',
  validateBody(authLoginSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const clientIp =
        (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || 'unknown';
      const result = await authService.login(req.body, clientIp);

      setSessionCookie(res, result.token);

      return sendSuccess(res, {
        user: result.user,

        csrfToken: result.csrfToken,
      });
    } catch (error: any) {
      const isLocked = error.message.includes('locked') || error.message.includes('excessive');
      return sendError(
        res,
        isLocked ? 'Try again later' : 'Invalid email or password',
        isLocked ? 429 : 401,
      );
    }
  },
);

/**
 * POST /api/auth/logout
 * Invalidate session in Redis and remove browser cookies.
 */
router.post(
  '/logout',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (req.user) {
        await authService.logout(req.user.sessionId, req.user.id);
      }
      res.clearCookie('token', { path: '/' });
      res.clearCookie('session_token', { path: '/' });
      return sendSuccess(res, { message: 'Logged out successfully' });
    } catch (error: any) {
      return sendError(res, error.message, 500);
    }
  },
);

/**
 * GET /api/auth/me
 * Retrieve profile of currently authenticated user.
 */
router.get(
  '/me',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const session = await authService.getSession(req.user!.sessionId);
      return sendSuccess(res, {
        user: req.fullUser,
        csrfToken: session?.csrfToken,
      });
    } catch (error: any) {
      return sendError(res, error.message, 500);
    }
  },
);

/**
 * GET /api/auth/csrf-token
 * Fetch fresh CSRF token for the current session.
 */
router.get('/csrf-token', authenticateSession, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const session = await authService.getSession(req.user!.sessionId);
    if (!session) {
      return sendError(res, 'Session not found', 404);
    }
    return sendSuccess(res, { csrfToken: session.csrfToken });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

const signup = z
  .object({
    name: z.string().trim().min(2).max(100),
    organization: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254),
    password: z
      .string()
      .min(10)
      .refine((v) => Buffer.byteLength(v) <= 72, 'Maximum password length is 72 bytes'),
  })
  .strict();
router.post('/register', validateBody(signup.omit({ password: true })), async (req, res) => {
  try {
    await authService.register(req.body);
    return sendSuccess(res, { created: true }, 201);
  } catch (err: any) {
    if (err.code === '23505') return sendSuccess(res, { created: true }, 201);
    return sendError(res, 'Registration unavailable', 503);
  }
});
router.post('/recover', validateBody(signup.pick({ email: true })), async (req, res, next) => {
  try {
    await recover(req.body.email);
    return sendSuccess(res, { requested: true }, 202);
  } catch (e) {
    next(e);
  }
});
router.post(
  '/redeem',
  validateBody(signup.pick({ password: true }).extend({ token: z.string().regex(/^[a-f0-9]{64}$/) })),
  async (req, res, next) => {
    try {
      const email = await redeem(req.body.token, req.body.password);
      if (!email) return sendError(res, 'Link expired or already used. Request another link.', 400);
      return sendSuccess(res, { email });
    } catch (e) {
      next(e);
    }
  },
);
export default router;
