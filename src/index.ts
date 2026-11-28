// Must stay the first import: loads .env before app.ts reads CLIENT_URL.
import 'dotenv/config';
import app from './app';
import { MIN_JWT_SECRET_LENGTH } from './config/auth';

const requiredEnvVars = ['JWT_SECRET', 'DATABASE_URL'];
const missingVars = requiredEnvVars.filter((v) => !process.env[v]);
if (missingVars.length > 0) {
  console.error(`Missing required environment variables: ${missingVars.join(', ')}`);
  process.exit(1);
}
// A short HS256 secret can be brute-forced offline from any captured token (SEC-19).
if ((process.env.JWT_SECRET as string).length < MIN_JWT_SECRET_LENGTH) {
  console.error(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`);
  process.exit(1);
}

// On Vercel the exported app is invoked as a serverless function; locally we listen.
if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

export default app;
