import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Writable } from 'stream';
import { createHttpLogger, createLogger } from '../src/lib/logger';
import { api } from './helpers';

describe('request ids', () => {
  it('every response carries an X-Request-Id', async () => {
    const res = await api().get('/api/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a safe upstream id is kept; an unsafe one is replaced', async () => {
    expect((await api().get('/api/health').set('X-Request-Id', 'edge-abc12345')).headers['x-request-id']).toBe('edge-abc12345');
    const evil = await api().get('/api/health').set('X-Request-Id', '<script>alert(1)</script>');
    expect(evil.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('structured request logs', () => {
  function capture() {
    const lines: Record<string, unknown>[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        for (const line of chunk.toString().split('\n').filter(Boolean)) lines.push(JSON.parse(line));
        done();
      },
    });
    const previous = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'info';
    const logger = createLogger(stream);
    process.env.LOG_LEVEL = previous;
    const app = express();
    app.use(createHttpLogger(logger));
    app.get('/thing', (_req, res) => {
      res.cookie('access_token', 'SECRET-SET-COOKIE-VALUE');
      res.json({ ok: true });
    });
    app.get('/boom', (_req, res) => res.status(500).json({}));
    return { app, lines };
  }

  it('logs method, path, status, latency and request id as JSON, with secrets redacted', async () => {
    const { app, lines } = capture();
    await request(app)
      .get('/thing?token=SECRET-QUERY-TOKEN')
      .set('Cookie', 'access_token=SECRET-COOKIE-VALUE')
      .set('Authorization', 'Bearer SECRET-BEARER-VALUE');

    const line = lines.find((l) => (l.req as { path?: string })?.path === '/thing');
    expect(line).toBeDefined();
    expect(line).toMatchObject({ level: 30, service: 'edtech-api', req: { method: 'GET', path: '/thing' }, res: { statusCode: 200 } });
    expect(typeof line!.responseTime).toBe('number');
    expect((line!.req as { id?: string }).id).toBeTruthy();

    const raw = JSON.stringify(lines);
    for (const secret of ['SECRET-QUERY-TOKEN', 'SECRET-COOKIE-VALUE', 'SECRET-BEARER-VALUE', 'SECRET-SET-COOKIE-VALUE']) {
      expect(raw).not.toContain(secret);
    }
    expect(raw).toContain('[redacted]');
  });

  it('5xx responses log at error level', async () => {
    const { app, lines } = capture();
    await request(app).get('/boom');
    expect(lines.find((l) => (l.req as { path?: string })?.path === '/boom')?.level).toBe(50);
  });
});

describe('readiness', () => {
  it('/api/ready checks the database', async () => {
    const res = await api().get('/api/ready');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ready', database: 'ok' });
    expect(typeof res.body.data.latencyMs).toBe('number');
  });

  it('/api/ready answers 503 without leaking details when the database fails', async () => {
    const prisma = (await import('../src/config/prisma')).default;
    const spy = vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('connect ECONNREFUSED db.internal:5432 password=hunter2'));
    const res = await api().get('/api/ready');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|hunter2|db\.internal/);
  });
});
