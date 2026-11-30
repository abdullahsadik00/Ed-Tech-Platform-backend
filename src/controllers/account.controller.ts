import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { httpsUrl } from '../utils/validation';
import { audit } from '../services/audit.service';
import { deleteAccount, exportAccount } from '../services/privacy.service';
import { PUBLIC_USER_SELECT, clearSessionCookies } from './auth.controller';

// Your own account (SEC-17 rights: access, rectification, erasure; BUG-09 profile).

const profileSchema = z
  .object({
    firstName: z.string().trim().min(2).max(50),
    lastName: z.string().trim().min(2).max(50),
    bio: z.string().trim().max(1000).nullable(),
    // https only, like all user-supplied media (SEC-01); null or '' removes it.
    avatar: z.union([httpsUrl, z.literal('')]).nullable(),
  })
  .partial()
  .strict();

/** PATCH /api/account/profile: name, bio and avatar link. Only the fields sent change. */
export const updateProfile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { bio, avatar, ...names } = profileSchema.parse(req.body);
    const data = {
      ...names,
      ...(bio !== undefined && { bio: bio || null }),
      ...(avatar !== undefined && { avatar: avatar || null }),
    };
    if (Object.keys(data).length === 0) throw new CustomError(400, 'Nothing to update');
    const user = await prisma.user.update({ where: { id: req.user!.id }, data, select: PUBLIC_USER_SELECT });
    res.json({ success: true, data: { user } });
  } catch (error) {
    next(error);
  }
};

/** GET /api/account/export: everything we hold about you, as a JSON download. */
export const exportData = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await exportAccount(req.user!.id);
    await audit(req, { action: 'account.exported', entityType: 'User', entityId: req.user!.id, organizationId: null });
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition', `attachment; filename="edtech-account-${date}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  } catch (error) {
    next(error);
  }
};

const deleteSchema = z.object({
  password: z.string().min(1).max(200),
  confirm: z.literal('DELETE', { message: 'Type DELETE to confirm' }),
});

/** POST /api/account/delete: anonymises the account after re-checking the password. */
export const deleteMyAccount = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { password } = deleteSchema.parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { id: true, password: true } });
    if (!(await bcrypt.compare(password, user.password))) {
      throw new CustomError(400, 'Validation failed', [{ field: 'password', message: 'Password is incorrect' }]);
    }
    // Logged first, so the record exists even though the person is gone afterwards.
    // The entry holds only ids, no name or email.
    await audit(req, { action: 'account.deleted', entityType: 'User', entityId: user.id, organizationId: null });
    await deleteAccount(user.id);
    clearSessionCookies(res);
    res.json({ success: true, data: { deleted: true } });
  } catch (error) {
    next(error);
  }
};
