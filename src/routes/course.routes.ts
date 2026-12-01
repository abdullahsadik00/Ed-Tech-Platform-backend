import { Router } from 'express';
import { validateIdParams } from '../middlewares/validate';
import {
  createCourse,
  getCourses,
  getCourseById,
  updateCourse,
  publishCourse,
  getInstructorCourses,
} from '../controllers/course.controller';
import {
  createSection,
  reorderSections,
} from '../controllers/section.controller';
import {
  enrollInCourse,
  checkEnrollment,
} from '../controllers/enrollment.controller';
import { authenticate, optionalAuthenticate } from '../middlewares/auth';
import { requireAuthor } from '../services/tenant.service';
import { getCourseLearners } from '../controllers/learners.controller';

const router = Router();
validateIdParams(router, 'id', 'courseId');

router.get('/', getCourses);
router.get(
  '/mine',
  authenticate,
  requireAuthor,
  getInstructorCourses
);
router.get('/:id', optionalAuthenticate, getCourseById);

router.post(
  '/',
  authenticate,
  requireAuthor,
  createCourse
);
router.put(
  '/:id',
  authenticate,
  requireAuthor,
  updateCourse
);
router.put(
  '/:id/publish',
  authenticate,
  requireAuthor,
  publishCourse
);

router.post(
  '/:courseId/sections',
  authenticate,
  requireAuthor,
  createSection
);

router.put(
  '/:courseId/sections/order',
  authenticate,
  requireAuthor,
  reorderSections
);

router.get('/:courseId/learners', authenticate, requireAuthor, getCourseLearners);

router.post('/:courseId/enroll', authenticate, enrollInCourse);
router.get('/:courseId/enrollment', authenticate, checkEnrollment);

export { router as courseRoutes };
