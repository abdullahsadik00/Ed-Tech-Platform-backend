import { Router } from 'express';
import { login, logout, logoutAll, me, refresh, signUp } from '../controllers/auth.controller';
import { authenticate, optionalAuthenticate } from '../middlewares/auth';

const router = Router();
router.post('/signup', signUp);
router.post('/login', login);
router.post('/refresh', refresh);
router.post('/logout', optionalAuthenticate, logout);
router.post('/logout-all', authenticate, logoutAll);
router.get('/me', authenticate, me);

export { router as authRoutes };
