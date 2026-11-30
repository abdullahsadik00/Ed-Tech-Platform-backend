import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { createHttpLogger } from './lib/logger';
import prisma from './config/prisma';
import { accountRoutes } from './routes/account.routes';
import { authRoutes } from './routes/auth.routes';
import { courseRoutes } from './routes/course.routes';
import { sectionRoutes } from './routes/section.routes';
import { subSectionRoutes } from './routes/subsection.routes';
import { enrollmentRoutes } from './routes/enrollment.routes';
import { progressRoutes } from './routes/progress.routes';
import { adminRoutes, instructorApplicationRoutes } from './routes/instructorApplication.routes';
import { invitationRoutes, organizationRoutes, orgRoutes } from './routes/organization.routes';
import { errorHandler } from './middlewares/errorHandler';
import { notFoundHandler } from './middlewares/notFoundHandler';
import { CustomError } from './utils/CustomError';
import { originCheck } from './middlewares/originCheck';
import { tenantContext } from './middlewares/tenant';

const app = express();

// Behind Vercel's proxy: trust the first hop so rate limiting keys on the real client IP.
// TRUST_PROXY overrides the hop count (e.g. 2 when the frontend's /api rewrite adds a hop).
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

// CLIENT_URL may list several origins, comma-separated (e.g. production + local dev).
export const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// First, so every request (including rejected ones) gets a request id and a log line.
app.use(createHttpLogger());
app.use(helmet());
app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);
app.use(express.json());
app.use(cookieParser());
// CSRF protection for cookie-authenticated, state-changing requests.
app.use(originCheck(allowedOrigins));
// Resolves X-Org-Id to a verified membership (or marketplace context) for every request.
app.use(tenantContext);

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // Same JSON error envelope as every other error (the default reply is plain text).
  handler: (_req, _res, next) => next(new CustomError(429, 'Too many requests. Please slow down and try again shortly.')),
});
app.use(limiter);

app.get('/api/health', (_req, res) => {
  res.json({ success: true, data: { status: 'ok' } });
});

// Readiness: the API can serve requests only if the database answers. For uptime
// monitors and deploy checks; /api/health above stays a cheap liveness probe.
app.get('/api/ready', async (req, res) => {
  const started = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ success: true, data: { status: 'ready', database: 'ok', latencyMs: Date.now() - started } });
  } catch (err) {
    req.log?.error({ err }, 'readiness check failed');
    // No error detail in the response: it could reveal connection strings or hosts.
    res.status(503).json({ hasError: true, message: 'Service unavailable', errors: [{ field: 'database', message: 'unreachable' }] });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/sections', sectionRoutes);
app.use('/api/subsections', subSectionRoutes);
app.use('/api/enrollments', enrollmentRoutes);
app.use('/api/progress', progressRoutes);
app.use('/api/instructor-applications', instructorApplicationRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/organizations', organizationRoutes);
app.use('/api/org', orgRoutes);
app.use('/api/invitations', invitationRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
