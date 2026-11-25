// Admin endpoints (orgs, API keys) and org-facing usage endpoints.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import {
  createServer, start, createPool, createRedis, withTx, createAuthenticator, requireScope, readiness,
  common, env, envInt, ApiError, generateApiKey, sha256Hex, API_KEY_PREFIX_LENGTH,
} from '@lab/common';

const PORT = envInt('PORT', 8084);
const ADMIN_TOKEN = env('ADMIN_TOKEN', 'admin-lab-token');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const pool = createPool();
const redis = createRedis();
const app = createServer('admin-api');
const authenticate = createAuthenticator({
  pool, redis, log: app.log,
  jwksUrl: `${common.authUrl()}/.well-known/jwks.json`,
  issuer: common.issuer(),
  apiKeyCacheTtlSeconds: common.apiKeyCacheTtl(),
});

const notFound = (what: string) => new ApiError(404, 'invalid_request_error', `${what} not found`, 'not_found');

function requireAdmin(req: FastifyRequest) {
  const given = req.headers['x-admin-token'];
  const ok = typeof given === 'string' && given.length === ADMIN_TOKEN.length && timingSafeEqual(Buffer.from(given), Buffer.from(ADMIN_TOKEN));
  if (!ok) throw new ApiError(401, 'authentication_error', 'Missing or invalid X-Admin-Token', 'invalid_admin_token');
}

// ---------------- admin ----------------
type KeyRow = { id: string; org_id: string; name: string; prefix: string; created_at: Date; revoked_at: Date | null; last_used_at: Date | null };
const keyView = (k: KeyRow) => ({
  id: k.id, org_id: k.org_id, name: k.name, prefix: k.prefix, created_at: k.created_at, revoked_at: k.revoked_at, last_used_at: k.last_used_at,
});

app.post('/admin/orgs', async (req, reply) => {
  requireAdmin(req);
  const body = z.object({
    name: z.string().trim().min(1).max(100),
    rate_limit_per_min: z.number().int().min(1).max(100000).optional(),
  }).parse(req.body ?? {});
  try {
    const { rows } = await pool.query(
      'insert into orgs (id, name, rate_limit_per_min) values ($1, $2, $3) returning *',
      [randomUUID(), body.name, body.rate_limit_per_min ?? 60],
    );
    req.log.info({ org_id: rows[0].id }, 'org created');
    return reply.code(201).send(rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw new ApiError(409, 'invalid_request_error', `Org "${body.name}" already exists`, 'conflict', 'name');
    }
    throw err;
  }
});

app.get<{ Params: { orgId: string } }>('/admin/orgs/:orgId', async (req) => {
  requireAdmin(req);
  if (!UUID.test(req.params.orgId)) throw notFound('Org');
  const { rows } = await pool.query('select * from orgs where id = $1', [req.params.orgId]);
  if (!rows[0]) throw notFound('Org');
  return rows[0];
});

app.post<{ Params: { orgId: string } }>('/admin/orgs/:orgId/api-keys', async (req, reply) => {
  requireAdmin(req);
  const { orgId } = req.params;
  if (!UUID.test(orgId)) throw notFound('Org');
  const body = z.object({ name: z.string().trim().min(1).max(100) }).parse(req.body ?? {});
  const idemKey = req.headers['idempotency-key'];
  const endpoint = `POST /admin/orgs/${orgId}/api-keys`;

  const stored = async () => {
    if (typeof idemKey !== 'string' || !idemKey) return null;
    const { rows } = await pool.query<{ response_status: number; response_body: unknown }>(
      `select response_status, response_body from idempotency_keys
       where key = $1 and endpoint = $2 and created_at > now() - interval '24 hours'`,
      [idemKey, endpoint],
    );
    return rows[0] ?? null;
  };

  const previous = await stored();
  if (previous) {
    req.log.info({ idempotency_key: idemKey }, 'idempotent replay');
    return reply.code(previous.response_status).header('idempotent-replayed', 'true').send(previous.response_body);
  }

  const org = await pool.query('select id from orgs where id = $1', [orgId]);
  if (!org.rows[0]) throw notFound('Org');

  const key = generateApiKey();
  const result = await withTx(pool, async (c) => {
    const { rows } = await c.query<KeyRow>(
      'insert into api_keys (id, org_id, name, prefix, key_hash) values ($1, $2, $3, $4, $5) returning *',
      [randomUUID(), orgId, body.name, key.slice(0, API_KEY_PREFIX_LENGTH), sha256Hex(key)],
    );
    const k = rows[0];
    const response = { id: k.id, name: k.name, prefix: k.prefix, key, created_at: k.created_at };
    if (typeof idemKey === 'string' && idemKey) {
      // Insert, or replace an expired (>24 h) entry. No row back = a concurrent request won.
      const saved = await c.query(
        `insert into idempotency_keys (key, endpoint, response_status, response_body) values ($1, $2, 201, $3)
         on conflict (key, endpoint) do update set response_status = excluded.response_status,
           response_body = excluded.response_body, created_at = now()
         where idempotency_keys.created_at <= now() - interval '24 hours'
         returning key`,
        [idemKey, endpoint, JSON.stringify(response)],
      );
      if (saved.rowCount === 0) throw new Error('IDEMPOTENCY_RACE');
    }
    return response;
  }).catch(async (err) => {
    if ((err as Error).message === 'IDEMPOTENCY_RACE') return null;
    throw err;
  });

  if (result === null) {
    const winner = await stored();
    if (winner) return reply.code(winner.response_status).header('idempotent-replayed', 'true').send(winner.response_body);
    throw new ApiError(409, 'invalid_request_error', 'Concurrent request with the same Idempotency-Key', 'conflict');
  }
  req.log.info({ org_id: orgId, api_key_id: result.id }, 'api key created');
  return reply.code(201).send(result);
});

app.get<{ Params: { orgId: string } }>('/admin/orgs/:orgId/api-keys', async (req) => {
  requireAdmin(req);
  if (!UUID.test(req.params.orgId)) throw notFound('Org');
  const org = await pool.query('select id from orgs where id = $1', [req.params.orgId]);
  if (!org.rows[0]) throw notFound('Org');
  const { rows } = await pool.query<KeyRow>('select * from api_keys where org_id = $1 order by created_at, id', [req.params.orgId]);
  return { data: rows.map(keyView) };
});

app.post<{ Params: { keyId: string } }>('/admin/api-keys/:keyId/revoke', async (req) => {
  requireAdmin(req);
  if (!UUID.test(req.params.keyId)) throw notFound('API key');
  const { rows } = await pool.query<KeyRow & { key_hash: string }>(
    'update api_keys set revoked_at = coalesce(revoked_at, now()) where id = $1 returning *',
    [req.params.keyId],
  );
  const k = rows[0];
  if (!k) throw notFound('API key');
  await redis.del(`apikey:${k.key_hash}`); // makes revocation immediate
  req.log.info({ api_key_id: k.id }, 'api key revoked');
  return keyView(k);
});

// ---------------- org-facing usage ----------------
async function usageCaller(req: FastifyRequest) {
  const p = await authenticate(req.headers.authorization);
  requireScope(p, 'usage:read');
  return p;
}

const encodeCursor = (createdAt: Date, id: string) => Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64');
function decodeCursor(cursor: string): { createdAt: string; id: string } {
  const [createdAt, id] = Buffer.from(cursor, 'base64').toString('utf8').split('|');
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt)) || !/^\d+$/.test(id)) {
    throw new ApiError(400, 'invalid_request_error', 'Invalid cursor', 'invalid_request', 'cursor');
  }
  return { createdAt, id };
}

const UsageQuery = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).optional(),
});

type UsageRow = {
  id: string; event_id: string; request_id: string; org_id: string; credential_type: string; credential_id: string; model: string;
  prompt_tokens: number; completion_tokens: number; total_tokens: number; cost_micro_usd: string; stream: boolean;
  created_at: Date; recorded_at: Date;
};

app.get('/v1/usage', async (req) => {
  const p = await usageCaller(req);
  const q = UsageQuery.parse(req.query);
  const where = ['org_id = $1'];
  const params: unknown[] = [p.orgId];
  if (q.from) { params.push(q.from); where.push(`created_at >= $${params.length}`); }
  if (q.to) { params.push(q.to); where.push(`created_at < $${params.length}`); }
  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    params.push(c.createdAt, c.id);
    where.push(`(created_at, id) > ($${params.length - 1}::timestamptz, $${params.length}::bigint)`);
  }
  params.push(q.limit + 1);
  const { rows } = await pool.query<UsageRow>(
    `select * from usage_records where ${where.join(' and ')} order by created_at, id limit $${params.length}`,
    params,
  );
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    data: page.map((r) => ({ ...r, id: Number(r.id), cost_micro_usd: Number(r.cost_micro_usd) })),
    has_more: hasMore,
    next_cursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
  };
});

app.get('/v1/usage/summary', async (req) => {
  const p = await usageCaller(req);
  const { day } = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'day must be YYYY-MM-DD') }).parse(req.query);
  if (Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    throw new ApiError(400, 'invalid_request_error', 'day is not a valid date', 'invalid_request', 'day');
  }
  const { rows } = await pool.query<{ model: string; request_count: number; total_tokens: string; cost_micro_usd: string }>(
    'select model, request_count, total_tokens, cost_micro_usd from daily_usage where org_id = $1 and day = $2 order by model',
    [p.orgId, day],
  );
  const models = rows.map((r) => ({
    model: r.model, request_count: r.request_count, total_tokens: Number(r.total_tokens), cost_micro_usd: Number(r.cost_micro_usd),
  }));
  return { day, models, total_cost_micro_usd: models.reduce((s, m) => s + m.cost_micro_usd, 0) };
});

app.get('/ready', async (_req, reply) => {
  const r = await readiness({ postgres: () => pool.query('select 1'), redis: () => redis.ping() });
  return reply.code(r.ok ? 200 : 503).send(r.body);
});

await start(app, PORT, async () => {
  await pool.end();
  redis.disconnect();
});
