# Mini Inference Lab

A small copy of a GPU cloud's Managed Inference product: an OpenAI-compatible API with auth, rate limiting, metering and billing. It's a practice target for exploring the system, writing a test strategy and building a test framework. This repo contains no tests apart from `scripts/smoke.ts`.

## Architecture

```
                 ┌──────────────┐  JWKS / revoked jti
   client ──────▶│   gateway    │◀──────────────────┐
  (API key or    │  :8080       │                   │
   OAuth JWT)    └──┬───┬───┬───┘            ┌──────┴───────┐
                    │   │   │ HTTP           │ auth-service │ :8081
         cache/rate │   │   └──────────────▶ │ (OAuth2 CC)  │
         limit      │   │                    └──────────────┘
              ┌─────▼┐  │ HTTP  ┌──────────────┐
              │Redis │  └──────▶│ model-worker │ :8082 (fake LLM)
              └──────┘          └──────────────┘
                    │ publish usage event
              ┌─────▼──────────┐   consume   ┌───────────────────┐
              │   RabbitMQ     │────────────▶│ metering-consumer │ :8083 (health only)
              │ exchange usage │             └─────────┬─────────┘
              └────────────────┘                       │ write
   admin / org ┌──────────────┐                 ┌──────▼─────┐
   usage API ─▶│  admin-api   │────────────────▶│  Postgres  │
               │  :8084       │                 └────────────┘
               └──────────────┘
```

One request, end to end:

1. The client calls `POST /v1/chat/completions` on the gateway with an API key or an OAuth JWT.
2. The gateway authenticates. API keys are looked up in Redis (`apikey:{sha256}`, 60 s TTL), then Postgres on a miss. JWTs are checked against auth-service's JWKS and the Redis deny-list `revoked:jti:{jti}`.
3. The gateway checks scope, validates the body, applies the per-org rate limit (Redis `ratelimit:{org}:{minute}`) and calls model-worker.
4. After a successful response (for streams, after the stream ends), the gateway publishes a usage event to exchange `usage` with routing key `usage.recorded`.
5. metering-consumer writes `usage_records` and updates `daily_usage` in one transaction. The unique `event_id` makes a redelivered event a no-op.
6. Orgs read their own usage from admin-api: `/v1/usage` and `/v1/usage/summary`.

| Path | What's there |
|---|---|
| `packages/common` | config, logger, pg/redis/rabbit helpers, shared auth, tokenizer, cost formula, error shape |
| `services/*` | gateway, auth-service, model-worker, metering-consumer, admin-api |
| `db/` | SQL migrations, seed data, `migrate.ts` |
| `docs/openapi.json` | API description, also served at `GET http://localhost:8080/openapi.json` |
| `k8s/`, `kind/` | Kubernetes manifests (kustomize) and the kind cluster config |
| `scripts/smoke.ts` | smoke check |

## Run it

Needs Docker Desktop (6 GB+ memory), Node 22+, and for Kubernetes `kind` and `kubectl`. Run `npm install` once (for the smoke script and typecheck).

> If `docker` isn't found in your shell, add Docker's CLI to your PATH:
> `echo 'export PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"' >> ~/.zshrc`

### Docker Compose

```sh
make up        # build and start everything, wait until healthy
make smoke     # prints SMOKE OK
make ps        # status
make logs      # follow all logs
make reset     # wipe DB and queues, start fresh
make down      # stop
```

### Kubernetes (kind)

```sh
make kind-up kind-load kind-deploy   # cluster, images, manifests (namespace mini-inference)
make kind-smoke                       # smoke through port-forwards on 18080/18081/18084
kubectl -n mini-inference apply -f k8s/jobs/curl-smoke-job.yaml   # in-cluster example Job
make kind-down
```

The gateway runs 2 replicas in Kubernetes. `kind-smoke` uses ports 18080, 18081 and 18084 so it doesn't clash with Compose. To re-run the curl Job, delete it first: `kubectl -n mini-inference delete job curl-smoke`.

## Ports and credentials

| Thing | Value |
|---|---|
| gateway | http://localhost:8080 |
| auth-service | http://localhost:8081 |
| model-worker | http://localhost:8082 (internal API, no auth) |
| metering-consumer | http://localhost:8083 (`/health`, `/ready`, `/stats`) |
| admin-api | http://localhost:8084 |
| Postgres | `localhost:5433`, user/pass/db `lab`/`lab`/`inference` |
| Redis | `localhost:6379` |
| RabbitMQ | AMQP `localhost:5672`, UI http://localhost:15672, `lab`/`lab` |
| Org acme | `11111111-1111-1111-1111-111111111111`, 60 requests/min |
| Org globex | `22222222-2222-2222-2222-222222222222`, 20 requests/min |
| API key acme | `sk-lab-acme-0000000000000000000001` |
| API key globex | `sk-lab-globex-00000000000000000002` |
| OAuth client acme | `acme-service` / `acme-secret`, scopes `inference:invoke usage:read` |
| OAuth client globex | `globex-readonly` / `globex-secret`, scope `usage:read` (cannot invoke) |
| Models | `fb-small` 200 micro-USD per 1K tokens, max 256 output tokens; `fb-large` 1500, max 512 |
| Admin token | header `X-Admin-Token: admin-lab-token` (env `ADMIN_TOKEN`) |

## Rules worth knowing

**Tokenizer.** A token is a whitespace-separated word. `prompt_tokens` = for each message, its word count plus 3 (role overhead), summed.

**Fake model output.** The worker takes the words of the last user message (without the `!long` marker) and repeats them in a cycle. It produces `min(max_tokens, 12)` words, or exactly `max_tokens` words if the message contains `!long`. `finish_reason` is `length` when `max_tokens < 12` or `!long` is used, otherwise `stop`.

**Cost.** `cost_micro_usd = ceil(total_tokens × price_per_1k_tokens_micro_usd / 1000)`, using integer arithmetic. All money is stored as integer micro-USD (1 USD = 1,000,000).

**Billing day.** `daily_usage.day` is the UTC date of the request's `created_at`.

**Delivery.** Events are at-least-once. Consumer idempotency comes from `usage_records.event_id unique`. Bad messages go straight to `usage.dead`. DB errors are retried up to 3 times, then dead-lettered.

**Streams.** If the client disconnects mid-stream, no usage is recorded.

### Knobs (env vars, e.g. `FAIL_RATE=0.3 make up`)

| Var | Service | Default | Effect |
|---|---|---|---|
| `TTFT_MS` / `TOKEN_MS` | model-worker | 150 / 20 | latency before the first token / per token |
| `FAIL_RATE` / `HANG_RATE` | model-worker | 0 / 0 | share of requests that return 500 / never answer |
| `MODEL_TIMEOUT_MS` | gateway | 10000 | model timeout → 504 |
| `CONSUMER_DELAY_MS` | metering-consumer | 0 | sleep before each message (eventual consistency) |
| `TOKEN_TTL_SECONDS` | auth-service | 300 | access token lifetime |

## How to inspect

Logs (JSON, one line per event, with `request_id`):

```sh
docker compose logs -f gateway
docker compose logs gateway metering-consumer | grep <request_id>
kubectl -n mini-inference logs -l app=gateway -f --prefix
```

Postgres (`make psql`):

```sql
select * from usage_records order by id desc limit 5;
select * from daily_usage;
select id, name, prefix, revoked_at, last_used_at from api_keys;
```

Redis (`make redis-cli`):

```
KEYS apikey:*
TTL <key>
KEYS ratelimit:*
KEYS revoked:jti:*
```

RabbitMQ: the UI at http://localhost:15672 (lab/lab), or

```sh
docker compose exec rabbitmq rabbitmqctl list_queues name messages messages_unacknowledged
curl -s localhost:8083/stats
```

kubectl:

```sh
kubectl -n mini-inference get pods
kubectl -n mini-inference describe pod <pod>
kubectl -n mini-inference logs <pod> --previous
kubectl -n mini-inference port-forward svc/gateway 18080:8080
kubectl -n mini-inference get events --sort-by=.lastTimestamp
```

## Quick requests

```sh
curl -s localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer sk-lab-acme-0000000000000000000001" -H "Content-Type: application/json" \
  -d '{"model":"fb-small","messages":[{"role":"user","content":"hello world"}],"max_tokens":5}' | jq

TOKEN=$(curl -s -X POST localhost:8081/oauth/token -d grant_type=client_credentials \
  -d client_id=acme-service -d client_secret=acme-secret | jq -r .access_token)
curl -s localhost:8084/v1/usage -H "Authorization: Bearer $TOKEN" | jq
```
