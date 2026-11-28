import { Router } from 'express';
import { validateIdParams } from '../middlewares/validate';
import {
  updateSubSection,
  deleteSubSection,
} from '../controllers/subsection.controller';
import { authenticate } from '../middlewares/auth';
import { requireAuthor } from '../services/tenant.service';

const router = Router();
validateIdParams(router, 'id');

router.put(
  '/:id',
  authenticate,
  requireAuthor,
  updateSubSection
);
router.delete(
  '/:id',
  authenticate,
  requireAuthor,
  deleteSubSection
);

export { router as subSectionRoutes };
