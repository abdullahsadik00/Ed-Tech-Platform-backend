import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { MAX_PAGE_SIZE } from './course.controller';
import {
  addMember,
  changeMemberRole,
  createOrganization,
  listMembers,
  listOrganizations,
  myOrganizations,
  revokeMember,
} from '../services/organization.service';
import { acceptInvitation, inviteMember, listPendingInvitations, previewInvitation, revokeInvitation } from '../services/invitation.service';

const handle = (fn: (req: Request) => Promise<unknown>, status = 200) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ success: true, data: await fn(req) });
    } catch (error) {
      next(error);
    }
  };

const createSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Lowercase letters, numbers and dashes').min(2).max(60),
  type: z.enum(['SCHOOL', 'UNIVERSITY', 'COMPANY', 'TRAINING_PROVIDER', 'OTHER']).default('OTHER'),
  ownerEmail: z.string().email(),
});
const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});
const roleSchema = z.enum(['ORG_OWNER', 'ORG_ADMIN', 'TEACHER', 'LEARNER']);

/** POST /api/admin/organizations (platform ADMIN) */
export const adminCreateOrganization = handle((req) => createOrganization(createSchema.parse(req.body)), 201);
/** GET /api/admin/organizations (platform ADMIN) */
export const adminListOrganizations = handle((req) => {
  const { page, limit } = pageSchema.parse(req.query);
  return listOrganizations(page, limit);
});
/** GET /api/organizations/mine: organisations the user belongs to (for the switcher) */
export const getMyOrganizations = handle((req) => myOrganizations(req.user!.id));
/** GET /api/org/members (org owner/admin, X-Org-Id) */
export const getMembers = handle((req) => listMembers(req.tenant!.organizationId));
/** POST /api/org/members { email, role } */
export const postMember = handle((req) => {
  const { email, role } = z.object({ email: z.string().email(), role: roleSchema.default('LEARNER') }).parse(req.body);
  return addMember(req.tenant!, email, role);
}, 201);
/** PATCH /api/org/members/:id { role } */
export const patchMember = handle((req) => changeMemberRole(req.tenant!, Number(req.params.id), z.object({ role: roleSchema }).parse(req.body).role));
/** DELETE /api/org/members/:id */
export const deleteMember = handle((req) => revokeMember(req.tenant!, Number(req.params.id)));

const tokenSchema = z.object({ token: z.string().min(20).max(200) });

/** POST /api/org/invitations { email, role }: email an invitation (org owner/admin) */
export const postInvitation = handle((req) => {
  const { email, role } = z.object({ email: z.string().email(), role: roleSchema.default('LEARNER') }).parse(req.body);
  return inviteMember(req.tenant!, req.user!.id, email, role);
}, 201);
/** GET /api/org/invitations: pending invitations (no tokens) */
export const getInvitations = handle((req) => listPendingInvitations(req.tenant!.organizationId));
/** DELETE /api/org/invitations/:id */
export const deleteInvitation = handle((req) => revokeInvitation(req.tenant!, Number(req.params.id)));
/** GET /api/invitations/preview?token=: org name, role and invited email, for the invite page */
export const getInvitationPreview = handle((req) => previewInvitation(tokenSchema.parse(req.query).token));
/** POST /api/invitations/accept { token }: join the organisation (signed in as the invited email) */
export const postAcceptInvitation = handle((req) => acceptInvitation(req.user!.id, tokenSchema.parse(req.body).token));
