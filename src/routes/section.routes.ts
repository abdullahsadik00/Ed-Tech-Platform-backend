import { Router } from 'express';
import { validateIdParams } from '../middlewares/validate';
import {
  updateSection,
  deleteSection,
} from '../controllers/section.controller';
import { createSubSection } from '../controllers/subsection.controller';
import { authenticate } from '../middlewares/auth';
import { requireAuthor } from '../services/tenant.service';

const router = Router();
validateIdParams(router, 'id', 'sectionId');

router.put(
  '/:id',
  authenticate,
  requireAuthor,
  updateSection
);
router.delete(
  '/:id',
  authenticate,
  requireAuthor,
  deleteSection
);

router.post(
  '/:sectionId/subsections',
  authenticate,
  requireAuthor,
  createSubSection
);

export { router as sectionRoutes };
