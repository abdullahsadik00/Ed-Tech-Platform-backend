import { Router } from 'express';
import {
  deleteMember,
  getMembers,
  getMyOrganizations,
  patchMember,
  postMember,
  postInvitation,
  getInvitations,
  deleteInvitation,
  getInvitationPreview,
  postAcceptInvitation,
} from '../controllers/organization.controller';
import { invitationTokenLimiter, passwordEmailLimiters } from '../middlewares/rateLimit';
import { orgAuditLogs } from '../controllers/audit.controller';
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
orgRoutes.get('/audit-logs', orgAuditLogs);
orgRoutes.get('/invitations', getInvitations);
orgRoutes.post('/invitations', passwordEmailLimiters[0], postInvitation);
orgRoutes.delete('/invitations/:id', deleteInvitation);

/** /api/invitations: for the person invited (token from the email). */
export const invitationRoutes = Router();
invitationRoutes.get('/preview', invitationTokenLimiter, getInvitationPreview);
invitationRoutes.post('/accept', authenticate, invitationTokenLimiter, postAcceptInvitation);
