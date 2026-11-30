import { Router } from 'express';
import { authenticate } from '../middlewares/auth';
import { accountDeleteLimiter, accountExportLimiter } from '../middlewares/rateLimit';
import { deleteMyAccount, exportData, updateProfile } from '../controllers/account.controller';

// The signed-in person's own account. No ids in the path: it's always "me".
const router = Router();

router.patch('/profile', authenticate, updateProfile);
router.get('/export', authenticate, accountExportLimiter, exportData);
router.post('/delete', authenticate, accountDeleteLimiter, deleteMyAccount);

export { router as accountRoutes };
