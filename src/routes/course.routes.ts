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
} from '../controllers/section.controller';
import {
  enrollInCourse,
  checkEnrollment,
} from '../controllers/enrollment.controller';
import { authenticate, optionalAuthenticate, requireRole } from '../middlewares/auth';

const router = Router();
validateIdParams(router, 'id', 'courseId');

router.get('/', getCourses);
router.get(
  '/mine',
  authenticate,
  requireRole('INSTRUCTOR', 'ADMIN'),
  getInstructorCourses
);
router.get('/:id', optionalAuthenticate, getCourseById);

router.post(
  '/',
  authenticate,
  requireRole('INSTRUCTOR', 'ADMIN'),
  createCourse
);
router.put(
  '/:id',
  authenticate,
  requireRole('INSTRUCTOR', 'ADMIN'),
  updateCourse
);
router.put(
  '/:id/publish',
  authenticate,
  requireRole('INSTRUCTOR', 'ADMIN'),
  publishCourse
);

router.post(
  '/:courseId/sections',
  authenticate,
  requireRole('INSTRUCTOR', 'ADMIN'),
  createSection
);

router.post('/:courseId/enroll', authenticate, enrollInCourse);
router.get('/:courseId/enrollment', authenticate, checkEnrollment);

export { router as courseRoutes };
