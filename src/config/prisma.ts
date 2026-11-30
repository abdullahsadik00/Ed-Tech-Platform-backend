import { PrismaClient } from '@prisma/client';
import { tenantGuard } from './tenantGuard';

// Every query through this client passes the tenant guard (second isolation layer).
const createClient = () => new PrismaClient().$extends(tenantGuard);
type Client = ReturnType<typeof createClient>;

const globalForPrisma = globalThis as unknown as { prisma?: Client };

const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

/** Transaction client of the extended (guarded) client, for interactive $transaction callbacks. */
export type DbTransaction = Omit<Client, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;

export default prisma;
