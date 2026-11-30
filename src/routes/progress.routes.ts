import { Router } from 'express';
import { validateIdParams } from '../middlewares/validate';
import {
  getCourseProgress,
  markSubSectionComplete,
} from '../controllers/progress.controller';
import { authenticate } from '../middlewares/auth';

const router = Router();
validateIdParams(router, 'courseId', 'subSectionId');

router.get('/:courseId', authenticate, getCourseProgress);
router.post(
  '/:courseId/subsections/:subSectionId',
  authenticate,
  markSubSectionComplete
);

export { router as progressRoutes };
