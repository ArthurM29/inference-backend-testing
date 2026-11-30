// OpenAI-compatible inference API: auth, rate limiting, model calls, usage events.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import {
  createServer, start, createPool, createRedis, createAuthenticator, requireScope, readiness,
  common, envInt, ApiError, errorBody, type Principal,
} from '@lab/common';
import { generate, generateStream, workerHealthy, type StreamLine } from './worker.js';
import { createPublisher, type UsageEvent } from './publisher.js';

const PORT = envInt('PORT', 8080);
const MODEL_TIMEOUT_MS = envInt('MODEL_TIMEOUT_MS', 10000);
const SETTINGS_CACHE_MS = 30_000;
const openapi = JSON.parse(readFileSync(new URL('../../../docs/openapi.json', import.meta.url), 'utf8'));

const pool = createPool();
const redis = createRedis();
const app = createServer('gateway');
const publisher = createPublisher(app.log);
const authenticate = createAuthenticator({
  pool, redis, log: app.log,
  jwksUrl: `${common.authUrl()}/.well-known/jwks.json`,
  issuer: common.issuer(),
  apiKeyCacheTtlSeconds: common.apiKeyCacheTtl(),
});

// ---- small in-memory caches (30 s) for models and org rate limits ----
type Model = { id: string; price: string; max_output_tokens: number };
let modelsCache: { at: number; models: Model[] } | null = null;
async function getModels(): Promise<Model[]> {
  if (modelsCache && Date.now() - modelsCache.at < SETTINGS_CACHE_MS) return modelsCache.models;
  const { rows } = await pool.query<Model>('select id, price_per_1k_tokens_micro_usd as price, max_output_tokens from models order by id');
  modelsCache = { at: Date.now(), models: rows };
  return rows;
}

const orgLimits = new Map<string, { at: number; limit: number }>();
async function getOrgLimit(orgId: string): Promise<number> {
  const hit = orgLimits.get(orgId);
  if (hit && Date.now() - hit.at < SETTINGS_CACHE_MS) return hit.limit;
  const { rows } = await pool.query<{ rate_limit_per_min: number }>('select rate_limit_per_min from orgs where id = $1', [orgId]);
  if (!rows[0]) throw new ApiError(401, 'authentication_error', 'Organization not found', 'invalid_api_key');
  orgLimits.set(orgId, { at: Date.now(), limit: rows[0].rate_limit_per_min });
  return rows[0].rate_limit_per_min;
}

// Fixed 60-second window per org.
async function rateLimit(orgId: string): Promise<Record<string, string>> {
  const limit = await getOrgLimit(orgId);
  const nowSec = Math.floor(Date.now() / 1000);
  const minute = Math.floor(nowSec / 60);
  const key = `ratelimit:${orgId}:${minute}`;
  const res = await redis.multi().incr(key).expire(key, 120).exec();
  const count = Number(res?.[0]?.[1] ?? 0);
  const headers = { 'x-ratelimit-limit': String(limit), 'x-ratelimit-remaining': String(Math.max(0, limit - count)) };
  if (count > limit) {
    throw new ApiError(429, 'rate_limit_error', `Rate limit of ${limit} requests per minute exceeded`, 'rate_limit_exceeded', null, {
      ...headers, 'retry-after': String(60 - (nowSec % 60)),
    });
  }
  return headers;
}

async function auth(req: FastifyRequest): Promise<Principal> {
  return authenticate(req.headers.authorization);
}

// ---- request schema ----
const ChatRequest = z.object({
  model: z.string({ required_error: 'model is required' }).min(1),
  messages: z.array(z.object({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().min(1, 'content must be a non-empty string'),
  })).min(1, 'messages must be a non-empty array'),
  max_tokens: z.number().int().min(1).optional(),
  temperature: z.number().min(0).max(2).optional(),
  stream: z.boolean().optional().default(false),
  stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
});

// ---- routes ----
app.get('/v1/models', async (req) => {
  await auth(req);
  const models = await getModels();
  return { object: 'list', data: models.map((m) => ({ id: m.id, object: 'model', owned_by: 'firebird-lab' })) };
});

app.get('/openapi.json', async () => openapi);

app.get('/ready', async (_req, reply) => {
  const r = await readiness({ redis: () => redis.ping(), rabbitmq: publisher.ready, inference_engine: workerHealthy });
  return reply.code(r.ok ? 200 : 503).send(r.body);
});

app.post('/v1/chat/completions', async (req, reply) => {
  const startedAt = new Date();
  const principal = await auth(req);
  requireScope(principal, 'inference:invoke');

  const body = ChatRequest.parse(req.body ?? {});
  const model = (await getModels()).find((m) => m.id === body.model);
  if (!model) throw new ApiError(404, 'invalid_request_error', `The model '${body.model}' does not exist`, 'model_not_found', 'model');
  const maxTokens = body.max_tokens ?? 16;
  if (maxTokens > model.max_output_tokens) {
    throw new ApiError(400, 'invalid_request_error', `max_tokens must be between 1 and ${model.max_output_tokens} for ${model.id}`, 'invalid_request', 'max_tokens');
  }

  const rlHeaders = await rateLimit(principal.orgId);
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(startedAt.getTime() / 1000);
  const input = { model: model.id, messages: body.messages, max_tokens: maxTokens, stream: body.stream };

  const usageEvent = (prompt: number, completion: number): UsageEvent => ({
    event_id: randomUUID(),
    request_id: req.id,
    org_id: principal.orgId,
    credential_type: principal.credentialType,
    credential_id: principal.credentialId,
    model: model.id,
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    stream: body.stream,
    created_at: startedAt.toISOString(),
  });

  const publishUsage = async (event: UsageEvent) => {
    try {
      await publisher.publish(event);
      req.log.info({ event_id: event.event_id, total_tokens: event.total_tokens }, 'usage event published');
    } catch (err) {
      req.log.error({ err: (err as Error).message, event_id: event.event_id }, 'failed to publish usage event');
    }
  };

  if (!body.stream) {
    const out = await generate(input, req.id, MODEL_TIMEOUT_MS);
    const usage = { prompt_tokens: out.prompt_tokens, completion_tokens: out.completion_tokens, total_tokens: out.prompt_tokens + out.completion_tokens };
    await publishUsage(usageEvent(out.prompt_tokens, out.completion_tokens));
    reply.headers(rlHeaders);
    return {
      id, object: 'chat.completion', created, model: model.id,
      choices: [{ index: 0, message: { role: 'assistant', content: out.content }, finish_reason: out.finish_reason }],
      usage,
    };
  }

  // ---- streaming (SSE) ----
  const stream = await generateStream(input, req.id, MODEL_TIMEOUT_MS);
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-request-id': req.id,
    ...rlHeaders,
  });
  let clientGone = false;
  res.on('close', () => {
    if (!res.writableFinished) { clientGone = true; stream.abort(); }
  });
  const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  const chunk = (delta: Record<string, string>, finish: string | null) =>
    send({ id, object: 'chat.completion.chunk', created, model: model.id, choices: [{ index: 0, delta, finish_reason: finish }] });

  // Hold one token back so the last content chunk can carry finish_reason.
  let pending: string | null = null;
  let first = true;
  const flush = (finish: string | null) => {
    if (pending === null) return;
    chunk(first ? { role: 'assistant', content: pending + ' ' } : { content: pending + ' ' }, finish);
    first = false;
    pending = null;
  };

  let done: Extract<StreamLine, { done: true }> | null = null;
  try {
    const handle = (line: StreamLine) => {
      if ('done' in line) { done = line; return; }
      flush(null);
      pending = line.token;
    };
    handle(stream.first);
    for await (const line of stream.rest) {
      handle(line);
      if (done) break;
    }
  } catch (err) {
    if (!clientGone) req.log.error({ err: (err as Error).message }, 'model stream failed');
  }

  if (clientGone) {
    req.log.warn('client disconnected during stream; no usage recorded');
    return;
  }
  const final = done as Extract<StreamLine, { done: true }> | null;
  if (!final) {
    send(errorBody('api_error', 'The model backend stream ended unexpectedly', 'upstream_error'));
    res.end();
    return;
  }
  flush(final.finish_reason);
  if (body.stream_options?.include_usage) {
    send({
      id, object: 'chat.completion.chunk', created, model: model.id, choices: [],
      usage: { prompt_tokens: final.prompt_tokens, completion_tokens: final.completion_tokens, total_tokens: final.prompt_tokens + final.completion_tokens },
    });
  }
  res.write('data: [DONE]\n\n');
  res.end();
  await publishUsage(usageEvent(final.prompt_tokens, final.completion_tokens));
});

publisher.connect().catch((err) => app.log.warn({ err: err.message }, 'rabbitmq not available at startup; will retry on first publish'));

await start(app, PORT, async () => {
  await publisher.close();
  await pool.end();
  redis.disconnect();
});
