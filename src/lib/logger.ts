import { randomUUID } from 'crypto';
import { IncomingMessage, ServerResponse } from 'http';
import pino, { DestinationStream, Logger } from 'pino';
import pinoHttp from 'pino-http';

// Structured JSON logs (CLAUDE.md §7). One line per request with a request id,
// status, latency, user and org. Sensitive values are redacted, and only the path
// is logged, never the query string, because invite and reset links carry tokens.

export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'res.headers["set-cookie"]',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.token',
  '*.refreshToken',
  '*.accessToken',
];

export function createLogger(destination?: DestinationStream): Logger {
  return pino(
    {
      level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      base: { service: 'edtech-api' },
    },
    destination
  );
}

export const logger = createLogger();

// Accept an upstream id (e.g. from the proxy) only if it looks like one.
const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

type Req = IncomingMessage & { id?: string; originalUrl?: string; user?: { id: number }; tenant?: { organizationId: number } | null };

export function createHttpLogger(base: Logger = logger) {
  return pinoHttp({
    logger: base,
    genReqId: (req, res) => {
      const incoming = req.headers['x-request-id'];
      const id = typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    customProps: (req) => {
      const r = req as Req;
      return { userId: r.user?.id, organizationId: r.tenant?.organizationId };
    },
    serializers: {
      req: (req: Req & { raw?: Req }) => ({
        id: req.id,
        method: req.method,
        // Path only: query strings can carry single-use tokens.
        path: (req.raw?.originalUrl ?? req.url ?? '').split('?')[0],
        headers: { 'user-agent': req.headers?.['user-agent'], cookie: req.headers?.cookie, authorization: req.headers?.authorization },
      }),
      res: (res: ServerResponse & { headers?: Record<string, unknown> }) => ({ statusCode: res.statusCode, headers: res.headers }),
    },
  });
}
