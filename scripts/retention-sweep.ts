// Deletes records past their retention period (see src/config/legal.ts).
//   npm run retention:sweep
import prisma from '../src/config/prisma';
import { sweepExpiredData } from '../src/services/retention.service';

sweepExpiredData()
  .then((counts) => console.log('Deleted:', counts))
  .catch((err) => {
    console.error('Retention sweep failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
