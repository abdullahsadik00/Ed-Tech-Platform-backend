import { Router } from 'express';
import {
  deleteMember,
  getMembers,
  getMyOrganizations,
  patchMember,
  postMember,
} from '../controllers/organization.controller';
import { authenticate } from '../middlewares/auth';
import { requireOrgRole } from '../middlewares/tenant';
import { validateIdParams } from '../middlewares/validate';

/** /api/organizations: organisations of the signed-in user */
export const organizationRoutes = Router();
organizationRoutes.get('/mine', authenticate, getMyOrganizations);

/** /api/org: the current organisation (X-Org-Id). Member management is for owners and admins. */
export const orgRoutes = Router();
validateIdParams(orgRoutes, 'id');
orgRoutes.use(authenticate, requireOrgRole('ORG_OWNER', 'ORG_ADMIN'));
orgRoutes.get('/members', getMembers);
orgRoutes.post('/members', postMember);
orgRoutes.patch('/members/:id', patchMember);
orgRoutes.delete('/members/:id', deleteMember);
