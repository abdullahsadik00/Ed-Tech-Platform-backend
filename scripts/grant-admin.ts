// Grants the platform ADMIN role to an existing account. Admins can't sign up;
// this is the out-of-band way to create the first one.
//
//   npm run admin:grant -- someone@example.com
//
// Run with DATABASE_URL pointing at the target database. Prints what changed.
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error('Usage: npm run admin:grant -- <email>');
    process.exitCode = 1;
    return;
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
  if (!user) {
    console.error(`No account with email ${email}. Ask them to sign up first.`);
    process.exitCode = 1;
    return;
  }
  if (user.role === 'ADMIN') {
    console.log(`User ${user.id} is already an admin.`);
    return;
  }
  await prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
  // Operator action from the command line: no signed-in actor, so actorId is null.
  await prisma.auditLog.create({
    data: { action: 'user.role_granted', entityType: 'User', entityId: String(user.id), metadata: { from: user.role, to: 'ADMIN', via: 'admin:grant script' } },
  });
  console.log(`User ${user.id}: role ${user.role} -> ADMIN.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
