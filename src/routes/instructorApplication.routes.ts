import { Router } from 'express';
import { apply, myApplication, adminApprove, adminList, adminReject } from '../controllers/instructorApplication.controller';
import { authenticate, requireRole } from '../middlewares/auth';
import { validateIdParams } from '../middlewares/validate';
import { adminCreateOrganization, adminListOrganizations } from '../controllers/organization.controller';
import { adminAuditLogs } from '../controllers/audit.controller';

export const instructorApplicationRoutes = Router();
instructorApplicationRoutes.post('/', authenticate, apply);
instructorApplicationRoutes.get('/me', authenticate, myApplication);

/** Platform-admin endpoints. Everything under /api/admin requires ADMIN. */
export const adminRoutes = Router();
validateIdParams(adminRoutes, 'id');
adminRoutes.use(authenticate, requireRole('ADMIN'));
adminRoutes.get('/instructor-applications', adminList);
adminRoutes.post('/instructor-applications/:id/approve', adminApprove);
adminRoutes.post('/instructor-applications/:id/reject', adminReject);
adminRoutes.get('/organizations', adminListOrganizations);
adminRoutes.post('/organizations', adminCreateOrganization);
adminRoutes.get('/audit-logs', adminAuditLogs);
