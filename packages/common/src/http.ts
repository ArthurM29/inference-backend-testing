import Fastify, { type FastifyError } from 'fastify';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { createLogger } from './logger.js';
import { ApiError, errorBody, fromZod } from './errors.js';

// Fastify app with JSON logs, request IDs, OpenAI-style errors and GET /health.
export function createServer(service: string) {
  const app = Fastify({
    loggerInstance: createLogger(service),
    requestIdHeader: false,
    requestIdLogLabel: 'request_id',
    genReqId: (req) => {
      const h = req.headers['x-request-id'];
      return typeof h === 'string' && h.length > 0 && h.length <= 128 ? h : randomUUID();
    },
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  app.setErrorHandler((err: FastifyError | ApiError | ZodError, req, reply) => {
    let e: ApiError;
    if (err instanceof ApiError) e = err;
    else if (err instanceof ZodError) e = fromZod(err);
    else if (typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500) {
      e = new ApiError(err.statusCode, 'invalid_request_error', err.message, err.code ?? null);
    } else {
      req.log.error({ err }, 'unhandled error');
      e = new ApiError(500, 'api_error', 'Internal server error', 'internal_error');
    }
    if (e.status >= 500) req.log.error({ status: e.status, code: e.code }, e.message);
    reply.headers(e.headers).code(e.status).send(errorBody(e.type, e.message, e.code, e.param));
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send(errorBody('invalid_request_error', `Unknown route ${req.method} ${req.url.split('?')[0]}`, 'not_found'));
  });

  app.get('/health', async () => ({ status: 'ok' }));

  return app;
}

export type App = ReturnType<typeof createServer>;

// Start listening and close cleanly on SIGTERM/SIGINT.
export async function start(app: App, port: number, onClose: () => Promise<void> = async () => {}) {
  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    try {
      await app.close();
      await onClose();
    } catch (err) {
      app.log.error({ err }, 'error during shutdown');
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  await app.listen({ port, host: '0.0.0.0' });
}

// Readiness helper: run checks, 200 if all pass, 503 with details otherwise.
export async function readiness(checks: Record<string, () => Promise<unknown>>) {
  const results: Record<string, string> = {};
  let ok = true;
  for (const [name, check] of Object.entries(checks)) {
    try {
      await Promise.race([check(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000))]);
      results[name] = 'ok';
    } catch (err) {
      ok = false;
      results[name] = (err as Error).message || 'failed';
    }
  }
  return { ok, body: { status: ok ? 'ready' : 'not_ready', checks: results } };
}
