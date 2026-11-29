import { Request, Response, NextFunction, ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { CustomError } from '../utils/CustomError';
import { logger } from '../lib/logger';

const send = (res: Response, status: number, message: string, errors: unknown[] = []) => {
  res.status(status).json({ hasError: true, message, errors });
};

// Errors raised by body-parser (express.json) carry an HTTP status and `expose: true`
// for client mistakes such as malformed JSON (400) or an oversized body (413).
type HttpError = Error & { status?: number; statusCode?: number; expose?: boolean; type?: string };

const BODY_PARSER_MESSAGES: Record<string, string> = {
  'entity.parse.failed': 'Malformed JSON body',
  'entity.too.large': 'Request body too large',
};

export const errorHandler: ErrorRequestHandler = (
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (err instanceof CustomError) {
    send(res, err.statusCode, err.message, err.errors);
    return;
  }

  if (err instanceof ZodError) {
    send(
      res,
      400,
      'Validation failed',
      err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
    );
    return;
  }

  // Known Prisma errors that are the client's fault rather than the server's.
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') return send(res, 409, 'Resource already exists');
    if (err.code === 'P2025') return send(res, 404, 'Resource not found');
  }

  const httpErr = err as HttpError;
  const status = httpErr.status ?? httpErr.statusCode;
  if (httpErr.expose && status && status >= 400 && status < 500) {
    send(res, status, BODY_PARSER_MESSAGES[httpErr.type ?? ''] ?? 'Bad request');
    return;
  }

  // Only unexpected errors are logged in full (with the request id); 4xx responses
  // are normal API behaviour and appear in the request log line.
  (req.log ?? logger).error({ err }, 'unhandled error');
  send(res, 500, 'Internal Server Error');
};
