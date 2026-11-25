// Smoke check for a running lab. Uses only built-in fetch. Exits 1 on the first failure.
const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:8080';
const AUTH = process.env.AUTH_URL ?? 'http://localhost:8081';
const ADMIN = process.env.ADMIN_URL ?? 'http://localhost:8084';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? 'admin-lab-token';
const ACME_KEY = 'sk-lab-acme-0000000000000000000001';
const ACME_ORG = '11111111-1111-1111-1111-111111111111';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function fail(step: string, detail: unknown): never {
  console.log(`✗ ${step}`);
  console.log(typeof detail === 'string' ? `  ${detail}` : detail);
  process.exit(1);
}

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    fail(name, (err as Error).message);
  }
}

function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

// Reads the body only when the status is wrong, so callers can still read it on success.
async function expectStatus(res: Response, status: number, label: string) {
  if (res.status !== status) throw new Error(`${label}: expected ${status}, got ${res.status} ${await res.text()}`);
}

const bearer = (cred: string) => ({ authorization: `Bearer ${cred}`, 'content-type': 'application/json' });

async function chat(cred: string, body: Json) {
  return fetch(`${GATEWAY}/v1/chat/completions`, { method: 'POST', headers: bearer(cred), body: JSON.stringify(body) });
}

async function token(clientId: string, secret: string): Promise<string> {
  const res = await fetch(`${AUTH}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret }),
  });
  await expectStatus(res, 200, `token for ${clientId}`);
  return ((await res.json()) as Json).access_token;
}

const smokeStart = new Date(Date.now() - 5000).toISOString();
let requestId = '';
let usage: Json;

await step('GET /v1/models lists fb-small', async () => {
  const res = await fetch(`${GATEWAY}/v1/models`, { headers: bearer(ACME_KEY) });
  check(res.status === 200, `expected 200, got ${res.status}`);
  const body = (await res.json()) as Json;
  check(body.data?.some((m: Json) => m.id === 'fb-small'), `fb-small missing: ${JSON.stringify(body)}`);
});

await step('non-streaming completion', async () => {
  const res = await chat(ACME_KEY, { model: 'fb-small', messages: [{ role: 'user', content: 'hello world from lab' }], max_tokens: 8 });
  await expectStatus(res, 200, 'request');
  requestId = res.headers.get('x-request-id') ?? '';
  check(requestId, 'missing x-request-id header');
  const body = (await res.json()) as Json;
  usage = body.usage;
  check(usage.total_tokens === usage.prompt_tokens + usage.completion_tokens, `usage does not add up: ${JSON.stringify(usage)}`);
  check(body.choices[0].finish_reason === 'length', `expected finish_reason length, got ${body.choices[0].finish_reason}`);
});

await step('streaming completion with usage chunk and [DONE]', async () => {
  const res = await chat(ACME_KEY, {
    model: 'fb-small', stream: true, stream_options: { include_usage: true },
    messages: [{ role: 'user', content: 'stream this please' }], max_tokens: 5,
  });
  check(res.status === 200, `expected 200, got ${res.status}`);
  check(res.headers.get('content-type')?.startsWith('text/event-stream'), 'expected text/event-stream');
  const text = await res.text();
  const events = text.split('\n\n').map((e) => e.trim()).filter(Boolean).map((e) => e.replace(/^data: /, ''));
  check(events[events.length - 1] === '[DONE]', 'stream did not end with [DONE]');
  const chunks = events.slice(0, -1).map((e) => JSON.parse(e));
  const content = chunks.filter((c) => c.choices?.[0]?.delta?.content);
  check(content.length >= 1, 'no content chunks');
  const usageChunk = chunks.find((c) => c.usage);
  check(usageChunk && usageChunk.choices.length === 0, 'missing usage chunk');
});

await step('usage record appears in GET /v1/usage', async () => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    let cursor: string | null = null;
    do {
      const qs = new URLSearchParams({ from: smokeStart, limit: '100', ...(cursor ? { cursor } : {}) });
      const res = await fetch(`${ADMIN}/v1/usage?${qs}`, { headers: bearer(ACME_KEY) });
      await expectStatus(res, 200, 'request');
      const page = (await res.json()) as Json;
      const rec = page.data.find((r: Json) => r.request_id === requestId);
      if (rec) {
        check(rec.org_id === ACME_ORG, `wrong org ${rec.org_id}`);
        check(rec.prompt_tokens === usage.prompt_tokens && rec.completion_tokens === usage.completion_tokens && rec.total_tokens === usage.total_tokens,
          `token counts differ: record ${JSON.stringify(rec)} vs response ${JSON.stringify(usage)}`);
        return;
      }
      cursor = page.next_cursor;
    } while (cursor);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`request ${requestId} not found in /v1/usage after 10 s`);
});

await step('OAuth: acme-service can invoke, globex-readonly gets 403', async () => {
  const acme = await token('acme-service', 'acme-secret');
  const ok = await chat(acme, { model: 'fb-small', messages: [{ role: 'user', content: 'hi via oauth' }], max_tokens: 4 });
  await expectStatus(ok, 200, 'acme-service');
  const globex = await token('globex-readonly', 'globex-secret');
  const denied = await chat(globex, { model: 'fb-small', messages: [{ role: 'user', content: 'hi' }], max_tokens: 4 });
  check(denied.status === 403, `globex-readonly: expected 403, got ${denied.status}`);
});

await step('new API key works, then 401 immediately after revoke', async () => {
  const adminHeaders = { 'x-admin-token': ADMIN_TOKEN, 'content-type': 'application/json' };
  const created = await fetch(`${ADMIN}/admin/orgs/${ACME_ORG}/api-keys`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ name: 'smoke' }) });
  await expectStatus(created, 201, 'create key');
  const key = (await created.json()) as Json;
  const before = await chat(key.key, { model: 'fb-small', messages: [{ role: 'user', content: 'new key' }], max_tokens: 2 });
  check(before.status === 200, `new key: expected 200, got ${before.status}`);
  const revoked = await fetch(`${ADMIN}/admin/api-keys/${key.id}/revoke`, { method: 'POST', headers: { 'x-admin-token': ADMIN_TOKEN } });
  check(revoked.status === 200, `revoke: expected 200, got ${revoked.status}`);
  const after = await chat(key.key, { model: 'fb-small', messages: [{ role: 'user', content: 'revoked key' }], max_tokens: 2 });
  check(after.status === 401, `revoked key: expected 401, got ${after.status}`);
});

console.log('SMOKE OK');
