import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { authRoutes } from './routes/auth.routes';
import { courseRoutes } from './routes/course.routes';
import { sectionRoutes } from './routes/section.routes';
import { subSectionRoutes } from './routes/subsection.routes';
import { enrollmentRoutes } from './routes/enrollment.routes';
import { progressRoutes } from './routes/progress.routes';
import { adminRoutes, instructorApplicationRoutes } from './routes/instructorApplication.routes';
import { errorHandler } from './middlewares/errorHandler';
import { notFoundHandler } from './middlewares/notFoundHandler';
import { originCheck } from './middlewares/originCheck';

const app = express();

// Behind Vercel's proxy: trust the first hop so rate limiting keys on the real client IP.
// TRUST_PROXY overrides the hop count (e.g. 2 when the frontend's /api rewrite adds a hop).
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

// CLIENT_URL may list several origins, comma-separated (e.g. production + local dev).
export const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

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

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
});
app.use(limiter);

app.get('/api/health', (_req, res) => {
  res.json({ success: true, data: { status: 'ok' } });
});

app.use('/api/auth', authRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/sections', sectionRoutes);
app.use('/api/subsections', subSectionRoutes);
app.use('/api/enrollments', enrollmentRoutes);
app.use('/api/progress', progressRoutes);
app.use('/api/instructor-applications', instructorApplicationRoutes);
app.use('/api/admin', adminRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
