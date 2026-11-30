# BUILD_SPEC — Mini Inference Lab

You are building a **small, realistic backend system** that a QA engineer will use as a practice target for interview preparation. It imitates a GPU-cloud company's *Managed Inference* product (an OpenAI-compatible API with metering and billing).

The learner will later **explore it, write a test strategy for it, and build their own test framework against it**. Your job is to build a **clean, working system** that is easy to run and inspect. Correctness matters more than features.

---

## 0. Ground rules (read first)

1. **Build exactly what this spec describes.** Don't add features, UIs, auth providers or services that aren't listed.
2. **Do NOT write an automated test suite** (no Jest/Vitest/Playwright tests, no `tests/` folder). The learner builds the test framework. The only test-like thing you write is the smoke script in §9.
3. Keep the code **simple and readable**: plain TypeScript, small files, no clever abstractions, no DI frameworks. Someone should be able to read a service in 10 minutes.
4. Node **22**, TypeScript, ESM. Allowed runtime dependencies only: `fastify`, `pg`, `ioredis`, `amqplib`, `jose`, `zod`, `pino`. Dev: `typescript`, `tsx`, `@types/*`. Ask before adding anything else.
5. Use npm workspaces (monorepo). One shared package for common code.
6. Every service must log **structured JSON** (pino) and include `request_id` in every log line related to a request.
7. All money is stored as **integers in micro-USD** (1 USD = 1,000,000). Never use floats for money.
8. When done, verify everything in §10 actually works, then commit locally (§11). **Don't create a GitHub repo or push anywhere.**

---

## 1. Architecture

```
                 ┌──────────────┐  JWKS / revoked jti
   client ──────▶│   gateway    │◀──────────────────┐
  (API key or    │  :8080       │                   │
   OAuth JWT)    └──┬───┬───┬───┘            ┌──────┴───────┐
                    │   │   │ HTTP           │ auth-service │ :8081
         cache/rate │   │   └──────────────▶ │ (OAuth2 CC)  │
         limit      │   │                    └──────────────┘
              ┌─────▼┐  │ HTTP  ┌──────────────────┐
              │Redis │  └──────▶│ inference-engine │ :8082 (fake LLM)
              └──────┘          └──────────────────┘
                    │ publish usage event
              ┌─────▼──────────┐   consume   ┌───────────────────┐
              │   RabbitMQ     │────────────▶│ billing-service   │ :8083 (health only)
              │ exchange usage │             └─────────┬─────────┘
              └────────────────┘                       │ write
   admin / org ┌──────────────┐                 ┌──────▼─────┐
   usage API ─▶│  admin-api   │────────────────▶│  Postgres  │
               │  :8084       │                 └────────────┘
               └──────────────┘
```

Services (each its own workspace under `services/`):

| Service | Port | Purpose |
|---|---|---|
| `gateway` | 8080 | OpenAI-compatible inference API, auth, rate limiting, publishes usage events |
| `auth-service` | 8081 | OAuth2 client-credentials token issuer, JWKS, revocation, introspection |
| `inference-engine` | 8082 | Fake deterministic "LLM" with configurable latency and failures |
| `billing-service` | 8083 | Consumes usage events → usage records + daily billing aggregates |
| `admin-api` | 8084 | Admin endpoints (orgs, API keys) + org-facing usage endpoints |

Infrastructure: **Postgres 16**, **Redis 7**, **RabbitMQ 3.13 with management plugin**.

Shared package `packages/common`: config loading from env, pg pool, redis client, rabbit connection helper, logger, auth helpers (API-key hashing/lookup, JWT verification), OpenAI-style error helper.

---

## 2. Data model (Postgres)

Plain SQL migrations in `db/migrations/NNN_name.sql`, applied in order by a small `db/migrate.ts` script (tracks applied files in a `schema_migrations` table). Seed data in `db/seed.sql` (idempotent: `ON CONFLICT DO NOTHING`).

```sql
orgs(
  id uuid primary key,
  name text not null unique,
  rate_limit_per_min int not null default 60,
  created_at timestamptz not null default now()
)

api_keys(
  id uuid primary key,
  org_id uuid not null references orgs(id),
  name text not null,
  prefix text not null,              -- first 12 chars of the plaintext key, for display
  key_hash text not null unique,     -- sha256 hex of the full plaintext key
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
)

oauth_clients(
  client_id text primary key,
  org_id uuid not null references orgs(id),
  secret_hash text not null,         -- sha256 hex
  scopes text[] not null             -- e.g. {inference:invoke,usage:read}
)

models(
  id text primary key,               -- 'fb-small', 'fb-large'
  price_per_1k_tokens_micro_usd bigint not null,
  max_output_tokens int not null
)

usage_records(
  id bigserial primary key,
  event_id uuid not null unique,     -- idempotency of event processing
  request_id text not null,
  org_id uuid not null references orgs(id),
  credential_type text not null check (credential_type in ('api_key','oauth')),
  credential_id text not null,       -- api_keys.id or oauth client_id
  model text not null references models(id),
  prompt_tokens int not null,
  completion_tokens int not null,
  total_tokens int not null,
  cost_micro_usd bigint not null,
  stream boolean not null,
  created_at timestamptz not null,   -- when the request happened (from the event)
  recorded_at timestamptz not null default now()
)

daily_usage(
  org_id uuid not null references orgs(id),
  day date not null,                 -- UTC date of created_at
  model text not null references models(id),
  request_count int not null,
  total_tokens bigint not null,
  cost_micro_usd bigint not null,
  primary key (org_id, day, model)
)

idempotency_keys(
  key text not null,
  endpoint text not null,
  response_status int not null,
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  primary key (key, endpoint)
)
```

Indexes: `usage_records(org_id, created_at, id)`, `api_keys(org_id)`.

**Cost formula** (implement exactly, in one shared function):
`cost_micro_usd = ceil(total_tokens * price_per_1k_tokens_micro_usd / 1000)` using integer/BigInt arithmetic.

### Seed data (fixed values — the learner relies on them)

| Thing | Value |
|---|---|
| Org 1 | `acme`, id `11111111-1111-1111-1111-111111111111`, rate limit 60/min |
| Org 2 | `globex`, id `22222222-2222-2222-2222-222222222222`, rate limit 20/min |
| API key acme | plaintext `sk-lab-acme-0000000000000000000001` |
| API key globex | plaintext `sk-lab-globex-00000000000000000002` |
| OAuth client acme | `client_id=acme-service`, `client_secret=acme-secret`, scopes `{inference:invoke,usage:read}` |
| OAuth client globex | `client_id=globex-readonly`, `client_secret=globex-secret`, scopes `{usage:read}` (no invoke!) |
| Model `fb-small` | price 200 micro-USD / 1K tokens, max_output_tokens 256 |
| Model `fb-large` | price 1500 micro-USD / 1K tokens, max_output_tokens 512 |
| Admin token | env `ADMIN_TOKEN`, default `admin-lab-token` |

---

## 3. auth-service (:8081)

OAuth2 **client credentials** only. Signs **RS256** JWTs with a key pair generated at startup (or loaded from env `JWT_PRIVATE_KEY_PEM` if set — the k8s setup sets it so all replicas share a key). Use `jose`.

| Endpoint | Behaviour |
|---|---|
| `GET /.well-known/openid-configuration` | issuer, `token_endpoint`, `jwks_uri`, `revocation_endpoint`, `introspection_endpoint`, `grant_types_supported: ["client_credentials"]` |
| `GET /.well-known/jwks.json` | public key(s), with `kid` |
| `POST /oauth/token` | form-urlencoded: `grant_type=client_credentials`, `client_id`, `client_secret`, optional `scope` (space-separated, must be a subset of the client's scopes; default = all client scopes). Also accept HTTP Basic auth for client credentials. Returns `{access_token, token_type:"Bearer", expires_in, scope}`. |
| `POST /oauth/revoke` | form: `token`. Store the token's `jti` in Redis key `revoked:jti:{jti}` with TTL = remaining lifetime. Always 200 (RFC 7009). |
| `POST /oauth/introspect` | form: `token`. Returns `{active:true, sub, scope, exp, iat, jti, org_id, client_id}` or `{active:false}` (expired, revoked or invalid). |
| `GET /health`, `GET /ready` | liveness / readiness (ready checks pg + redis) |

JWT claims: `iss` (env `ISSUER`, default `http://auth-service:8081`), `sub`=client_id, `aud`=`inference-api`, `scope`, `org_id`, `client_id`, `jti` (uuid), `iat`, `exp`. Lifetime from env `TOKEN_TTL_SECONDS` (default **300**).

OAuth errors use the RFC 6749 shape: `{error:"invalid_client"|"invalid_request"|"unsupported_grant_type"|"invalid_scope", error_description}`, with 400/401 as per the RFC.

---

## 4. gateway (:8080)

### Authentication (shared helper in `packages/common`, also used by admin-api)
`Authorization: Bearer <credential>`:
- If the credential starts with `sk-` → **API key**:
  1. `hash = sha256(key)`. Look in Redis `apikey:{hash}` (JSON: `{id, org_id, revoked:false}`), TTL **60 s** (env `APIKEY_CACHE_TTL_SECONDS`).
  2. On miss → Postgres; if found and not revoked → write to cache. Unknown or revoked → 401.
  3. Update `last_used_at` asynchronously (don't block the request).
- Otherwise → **JWT**: verify signature via the auth-service JWKS (cache JWKS in memory, refresh on unknown `kid`), check `iss`, `aud=inference-api`, `exp` (allow **30 s** clock skew max), then check Redis `revoked:jti:{jti}` → 401 if present.
- Missing or malformed header → 401.

### Authorization
- `/v1/chat/completions` requires API key, or JWT with scope `inference:invoke` (else **403**).
- Usage endpoints (admin-api) require API key, or JWT with scope `usage:read`.

### Endpoints
| Endpoint | Behaviour |
|---|---|
| `GET /v1/models` | OpenAI list format: `{object:"list", data:[{id, object:"model", owned_by:"firebird-lab"}]}` |
| `POST /v1/chat/completions` | see below |
| `GET /openapi.json` | serves `docs/openapi.yaml` converted to JSON (read the YAML file at startup with a tiny YAML-free approach: keep the source as `docs/openapi.json` instead if simpler — but the spec must exist and be accurate) |
| `GET /health`, `GET /ready` | ready checks redis, rabbit, inference-engine |

### `POST /v1/chat/completions`
Request (validate with zod):
```json
{ "model": "fb-small", "messages": [{"role":"user","content":"Hello there"}],
  "max_tokens": 16, "temperature": 0, "stream": false,
  "stream_options": {"include_usage": true} }
```
Validation → 400 `invalid_request_error`: messages non-empty array; roles in `system|user|assistant`; content non-empty string; `max_tokens` integer 1..model.max_output_tokens (default 16); `temperature` 0..2 (accepted, ignored). Unknown model → 404 `model_not_found`.

**Rate limiting** (before calling the model): fixed 60-second window per org, Redis `ratelimit:{org_id}:{epochMinute}` with `INCR` + `EXPIRE 120`. Limit = `orgs.rate_limit_per_min` (cache org limits in memory for 30 s). Over limit → **429** `rate_limit_exceeded` with `Retry-After` (seconds to next window) and headers `x-ratelimit-limit`, `x-ratelimit-remaining`.

**Non-streaming response** (OpenAI shape):
```json
{ "id":"chatcmpl-<uuid>", "object":"chat.completion", "created":<unix>, "model":"fb-small",
  "choices":[{"index":0,"message":{"role":"assistant","content":"..."},"finish_reason":"stop"|"length"}],
  "usage":{"prompt_tokens":N,"completion_tokens":M,"total_tokens":N+M} }
```

**Streaming** (`stream:true`): `Content-Type: text/event-stream`. One SSE event per completion token:
`data: {"id":..., "object":"chat.completion.chunk", "created":..., "model":..., "choices":[{"index":0,"delta":{"content":"<token> "},"finish_reason":null}]}`
First chunk's delta also has `"role":"assistant"`. The last content chunk has `finish_reason`. If `stream_options.include_usage` is true, send one more chunk with `choices: []` and the `usage` object. Then `data: [DONE]`.

**Usage event**: after a successful completion (streaming: after the stream finished), publish to RabbitMQ with **publisher confirms**:
- exchange `usage` (topic, durable), routing key `usage.recorded`, persistent message, `content_type: application/json`, `message_id = event_id`.
- body: `{event_id (uuid), request_id, org_id, credential_type, credential_id, model, prompt_tokens, completion_tokens, total_tokens, stream, created_at (ISO, request start time)}`
- If publishing fails, log an error with request_id (the request itself still succeeds).

**Request ID**: accept `x-request-id` or generate a uuid; return it in the `x-request-id` response header; forward it to inference-engine.

**Errors**: OpenAI shape everywhere: `{"error":{"message","type","param","code"}}`. Inference-engine failure → 502 `upstream_error`; inference-engine timeout (env `MODEL_TIMEOUT_MS`, default 10000) → 504.

---

## 5. inference-engine (:8082)

`POST /generate` `{model, messages, max_tokens, stream}` (internal API, no auth).

Deterministic fake model:
- **Tokenizer** (shared function in `packages/common`, document it in the README): a token = a whitespace-separated word. `prompt_tokens` = sum over all messages of word count of `content` **plus 3 per message** (role overhead).
- **Completion**: take the words of the last user message, repeat them cyclically to produce exactly `min(max_tokens, 12)` words if the last user message has no `!long` marker, otherwise exactly `max_tokens` words. `finish_reason` = `"length"` if output was cut by max_tokens, else `"stop"`. (So: max_tokens < 12 → length; `!long` → length; else stop.)
- Non-stream: JSON `{content, prompt_tokens, completion_tokens, finish_reason}`.
- Stream: newline-delimited JSON, one line per token `{"token":"word"}`, final line `{"done":true, prompt_tokens, completion_tokens, finish_reason}`.
- Latency: env `TTFT_MS` (default 150) before the first token, `TOKEN_MS` (default 20) per token.
- Failure injection (for resilience practice): env `FAIL_RATE` (0..1, default 0) → respond 500 randomly; env `HANG_RATE` (default 0) → never respond.
- Models known: `fb-small`, `fb-large` (no DB access; hardcode list).

---

## 6. billing-service (:8083)

- On startup assert topology:
  - exchange `usage` (topic, durable)
  - queue `usage.events` (durable, `x-dead-letter-exchange: usage.dlx`) bound with `usage.recorded`
  - exchange `usage.dlx` (fanout, durable) → queue `usage.dead` (durable)
  - (gateway also asserts the `usage` exchange so startup order doesn't matter)
- `prefetch(10)`. For each message, in **one DB transaction**:
  1. `INSERT INTO usage_records ... ON CONFLICT (event_id) DO NOTHING RETURNING id`
  2. Only if a row was inserted → upsert `daily_usage` (increment request_count, total_tokens, cost_micro_usd).
  3. Commit, then `ack`.
- Invalid message (bad JSON / schema) → `nack(requeue=false)` → goes to `usage.dead`.
- DB error → `nack(requeue=true)`, but track attempts with a header/in-memory counter keyed by `message_id`; after **3** failed attempts → `nack(requeue=false)` (dead-letter). Log every retry.
- Env `CONSUMER_DELAY_MS` (default 0): sleep before processing each message (to practise eventual consistency / waiting).
- `GET /health`, `GET /ready` (rabbit + pg connected), `GET /stats` → `{processed, duplicates_skipped, dead_lettered, retries}` counters since start.
- Graceful shutdown on SIGTERM: stop consuming, finish in-flight messages, close connections.

---

## 7. admin-api (:8084)

**Admin endpoints** — require header `X-Admin-Token: <ADMIN_TOKEN>` (else 401):
| Endpoint | Behaviour |
|---|---|
| `POST /admin/orgs` | `{name, rate_limit_per_min?}` → 201 org. Duplicate name → 409. |
| `GET /admin/orgs/:orgId` | org |
| `POST /admin/orgs/:orgId/api-keys` | `{name}` → 201 `{id, name, prefix, key, created_at}` (`key` = plaintext shown **once**, format `sk-lab-` + 32 random hex chars). Supports `Idempotency-Key` header: same key + same endpoint within 24 h → return the stored response (same status/body), don't create a second key. |
| `GET /admin/orgs/:orgId/api-keys` | list (never return hash or plaintext) |
| `POST /admin/api-keys/:keyId/revoke` | set `revoked_at` (idempotent: revoking twice → 200, same `revoked_at`), **delete Redis `apikey:{hash}`** so revocation is immediate. |

**Org-facing usage endpoints** — auth via the shared helper (API key, or JWT with `usage:read`); a caller only ever sees **its own org's** data:
| Endpoint | Behaviour |
|---|---|
| `GET /v1/usage?from=&to=&limit=&cursor=` | usage records of the caller's org, ordered by `(created_at, id)` ascending. `from`/`to` ISO timestamps (`from` inclusive, `to` exclusive). `limit` 1..100, default 20. **Cursor pagination**: response `{data:[...], has_more, next_cursor}`; cursor is opaque base64 of `created_at|id`. |
| `GET /v1/usage/summary?day=YYYY-MM-DD` | rows from `daily_usage` for the caller's org and day: `{day, models:[{model, request_count, total_tokens, cost_micro_usd}], total_cost_micro_usd}` |

`GET /health`, `GET /ready`.

---

## 8. Running it

### Docker Compose (`docker-compose.yml`)
- `postgres:16`, `redis:7`, `rabbitmq:3.13-management` — with healthchecks.
- `migrate` one-shot service: runs migrations + seed, then exits. App services `depends_on` it with `condition: service_completed_successfully`.
- One `Dockerfile` (multi-stage, `node:22-alpine`) with build arg `SERVICE` to build any service image.
- Exposed host ports: gateway 8080, auth 8081, inference-engine 8082, billing-service 8083, admin 8084, postgres **5433**→5432, redis 6379, rabbit 5672 + UI **15672** (user/pass `lab`/`lab`).
- Postgres user/pass/db: `lab`/`lab`/`inference`.

### Makefile targets
`up` (build + start, detached), `down`, `reset` (down -v, then up — fresh DB/queues), `logs` (follow all), `ps`, `smoke`, `psql` (open psql in the postgres container), `redis-cli`, `kind-up`, `kind-load`, `kind-deploy`, `kind-smoke`, `kind-down`.

### Kubernetes (`k8s/`, kustomize, for a local **kind** cluster)
- `kind/cluster.yaml`: cluster named `mini-inference`, 1 control-plane node.
- Namespace `mini-inference`. Deployments + Services for every app service and for postgres/redis/rabbitmq (lab-grade: single replica, `emptyDir` storage is fine).
- `ConfigMap` for non-secret config, `Secret` for passwords, admin token and `JWT_PRIVATE_KEY_PEM`.
- `Job` `migrate` (migrations + seed). App Deployments use an initContainer that waits for postgres, or tolerate startup ordering by retrying connections.
- **Readiness and liveness probes** on `/ready` and `/health`; resource requests/limits on every container (small, e.g. 100m/128Mi requests, 500m/256Mi limits).
- `gateway` runs **2 replicas** (so the learner sees load balancing and per-pod logs).
- `k8s/jobs/curl-smoke-job.yaml`: an example `Job` using `curlimages/curl` that calls `http://gateway:8080/v1/models` with the acme key and exits non-zero on failure. (The learner will later replace it with their own test-suite Job.)
- `kind-load` builds all images (tag `mini-inference/<service>:dev`) and `kind load docker-image`s them; manifests use `imagePullPolicy: IfNotPresent`.
- `kind-smoke`: port-forwards gateway (8080), admin-api (8084) and auth-service (8081) and runs the same smoke script.

---

## 9. Smoke script (`scripts/smoke.ts`, run with `npx tsx`)

Uses only built-in `fetch`. Base URLs from env (defaults localhost ports). Prints ✓/✗ per step, exits 1 on first failure. Steps:
1. `GET /v1/models` with acme key → 200, contains `fb-small`.
2. Non-streaming completion (acme key, `fb-small`, "hello world from lab", max_tokens 8) → 200, `usage.total_tokens == prompt_tokens + completion_tokens`, `finish_reason == "length"`.
3. Streaming completion with `include_usage` → receives ≥1 content chunk, a usage chunk, and `[DONE]`.
4. Poll `GET /v1/usage` (acme key) up to 10 s until the request_id from step 2 appears; check its token counts equal the response's `usage`.
5. Get OAuth token for `acme-service` → call completions → 200. Get token for `globex-readonly` → completions → 403.
6. Create a new key for acme via admin-api, use it → 200, revoke it, use it again → **401 immediately**.
7. Print `SMOKE OK`.

---

## 10. Definition of done (verify all of these yourself)

- [ ] `make up` from a clean clone starts everything; `docker compose ps` shows all app services healthy.
- [ ] `make smoke` prints `SMOKE OK`.
- [ ] `make reset && make smoke` works (clean state).
- [ ] RabbitMQ UI at http://localhost:15672 (lab/lab) shows exchanges `usage`, `usage.dlx` and queues `usage.events`, `usage.dead`.
- [ ] `make psql` → `select count(*) from usage_records;` returns the requests made by the smoke test.
- [ ] `make kind-up kind-load kind-deploy` → all pods Ready in namespace `mini-inference`; the `migrate` Job completed; `make kind-smoke` prints `SMOKE OK`.
- [ ] `kubectl -n mini-inference apply -f k8s/jobs/curl-smoke-job.yaml` → job succeeds.
- [ ] `npm run typecheck` passes for all workspaces.
- [ ] `docs/openapi.json` (or `.yaml`) describes every public endpoint of gateway and admin-api, including error responses, the SSE streaming response and pagination params.

## 11. Repository (local git only)

- Repo layout: `packages/common`, `services/*`, `db/`, `docs/`, `k8s/`, `scripts/`, `Dockerfile`, `docker-compose.yml`, `Makefile`, `README.md`.
- `README.md` for the learner: architecture diagram (copy §1), how to run (Compose and kind), all ports and seed credentials, the tokenizer rule, the cost formula, and a **"How to inspect"** section with ready-to-copy commands:
  - logs of one service (`docker compose logs -f gateway`, `kubectl -n mini-inference logs -l app=gateway -f`)
  - psql examples (`select * from usage_records order by id desc limit 5;`, `select * from daily_usage;`)
  - redis-cli examples (`KEYS apikey:*`, `TTL <key>`, `KEYS ratelimit:*`, `KEYS revoked:jti:*`)
  - RabbitMQ: UI, and `docker compose exec rabbitmq rabbitmqctl list_queues name messages messages_unacknowledged`
  - kubectl: `get pods`, `describe pod`, `logs --previous`, `port-forward`, `get events --sort-by=.lastTimestamp`
- Do **not** include any test framework, test cases or test strategy documents.
- `git init` (branch `main`), commit in sensible steps, and tag the final commit `v1-clean`. **Local only:** no remote, no push.
- Finish by printing: the folder path, a one-paragraph summary, and anything from §10 that you could not verify (and why).
