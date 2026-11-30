import { Router } from 'express';
import {
  changePassword,
  forgotPassword,
  login,
  logout,
  logoutAll,
  me,
  refresh,
  resendVerification,
  resetPassword,
  signUp,
  verifyEmail,
} from '../controllers/auth.controller';
import { authenticate, optionalAuthenticate } from '../middlewares/auth';
import { loginLimiters, passwordEmailLimiters, refreshLimiter, signupLimiter } from '../middlewares/rateLimit';

const router = Router();
router.post('/signup', signupLimiter, signUp);
router.post('/login', ...loginLimiters, login);
router.post('/refresh', refreshLimiter, refresh);
router.post('/logout', optionalAuthenticate, logout);
router.post('/logout-all', authenticate, logoutAll);
router.get('/me', authenticate, me);

// Password and email lifecycle (SEC-18). Endpoints that send email are limited per IP and per address.
router.post('/forgot-password', ...passwordEmailLimiters, forgotPassword);
router.post('/reset-password', passwordEmailLimiters[0], resetPassword);
router.post('/password', authenticate, ...loginLimiters, changePassword);
router.post('/verify-email', passwordEmailLimiters[0], verifyEmail);
router.post('/resend-verification', authenticate, ...passwordEmailLimiters, resendVerification);

export { router as authRoutes };
