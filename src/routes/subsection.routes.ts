import { Router } from 'express';
import { validateIdParams } from '../middlewares/validate';
import {
  updateSubSection,
  deleteSubSection,
} from '../controllers/subsection.controller';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
validateIdParams(router, 'id');

router.put(
  '/:id',
  authenticate,
  requireRole('INSTRUCTOR', 'ADMIN'),
  updateSubSection
);
router.delete(
  '/:id',
  authenticate,
  requireRole('INSTRUCTOR', 'ADMIN'),
  deleteSubSection
);

export { router as subSectionRoutes };
