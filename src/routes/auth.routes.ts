import { Router } from 'express';
import { login, logout, logoutAll, me, refresh, signUp } from '../controllers/auth.controller';
import { authenticate, optionalAuthenticate } from '../middlewares/auth';
import { loginLimiters, refreshLimiter, signupLimiter } from '../middlewares/rateLimit';

const router = Router();
router.post('/signup', signupLimiter, signUp);
router.post('/login', ...loginLimiters, login);
router.post('/refresh', refreshLimiter, refresh);
router.post('/logout', optionalAuthenticate, logout);
router.post('/logout-all', authenticate, logoutAll);
router.get('/me', authenticate, me);

export { router as authRoutes };
