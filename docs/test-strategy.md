# Test strategy

<!-- How we prove the requirements in requirements.md are met. Refer to requirements by ID (R1.1, ...). -->

## 1. Scope

<!-- What's in, what's out. Link to requirements.md. -->

## 2. Risks

<!-- Ranked by impact × likelihood. Each risk points to the flows it affects. -->

| # | Risk | Impact | Likelihood | Flows |
|---|---|---|---|---|
| R1 | | | | |

## 3. Test levels

| Level | What it proves | How | How many |
|---|---|---|---|
| Component | Each service does its own job correctly | Call one service directly: HTTP, or the RabbitMQ queue for billing-service. Real Redis, Postgres and RabbitMQ | Most tests |
| Integration | One connection between two services behaves correctly, especially when something fails | Short tests through the running stack, one interaction each (`tests/tests/integration`) | About 10 |
| E2E | The whole product works for a customer | Customer journeys through the running stack (`tests/tests/e2e`) | 1–2 |

Component tests already run against the real Redis, Postgres and RabbitMQ in Docker, so a service talking to its own storage needs no separate level.

### One flow at every level: asking a question and being billed

Each level asks a different question about the same flow (F3 Asking a question, F5 Billing). A check belongs to the lowest level that can prove it: that level is the fastest, and when it fails it names the broken service.

The flow: a customer sends a question to the gateway. The gateway checks the key, the request and the rate limit, gets the answer from inference-engine and returns it, then publishes a usage event to RabbitMQ. billing-service reads the event, calculates the cost and adds it to the customer's daily total. The customer reads their usage and bill from admin-api.

| Level | The question it answers | What it checks in this flow | What it leaves to other levels |
|---|---|---|---|
| **Component** | Does each service do its own job right? | **Gateway:** authentication, validation, answer format and token counts, streaming, rate limit; one usage event per answer with the right customer, key, model and tokens; no event for rejected questions. **billing-service** (events published straight into the queue): cost formula and rounding, daily totals per UTC day, a duplicate event recorded once, unreadable events set aside | Whether the other service understands what this one sends |
| **Integration** | Do two services work together, especially when something breaks? | **Gateway → billing:** everything answered is billed, exactly once (reconciliation); billing down, then back: nothing lost (R5.9); RabbitMQ down: answers still work, usage is lost (known gap); failed questions (502, 504) not billed | Field-by-field details, already proven by component tests |
| **E2E** | Can a customer actually do the job? | One journey: sign up, ask, see the usage and the bill; the bill matches the answer | Edge cases, errors, formats: too slow to run here, and a failure wouldn't say which service broke |

**Why not test everything end to end?** The cost formula, for example, could be checked through the whole product. But that test would take seconds instead of milliseconds, depend on four services, and when it failed, it would only say "the bill is wrong", not where. A billing component test says "billing rounds wrong". E2E proves the parts are connected; component tests prove each part is right.

**Why integration tests are mostly about failures:** the happy path between gateway and billing is already crossed by the E2E journey. What E2E can't show is what happens when the connection breaks: a service down, a message delivered twice, a broker restart. That's where the expensive bugs are (lost or doubled billing), and only a test that controls both sides can create those situations.

**How a failure points to its cause:** if E2E fails but all component tests pass, the problem is in a connection, so look at the integration tests. If a component test fails, that service is broken, and E2E will usually fail too.

**Where this flow stands**

| Level | Tests | Status |
|---|---|---|
| Component: gateway | `component/gateway/*` (incl. `usage-events.test.ts`) | Done |
| Component: billing-service | (none yet) | To do: cost and rounding, duplicate recorded once, unreadable event set aside |
| Integration | `integration/billing-reconciliation.test.ts`; `integration/outages/broker-down.test.ts` (runs on its own) | Reconciliation and RabbitMQ outage done; billing down and failed questions to do |
| E2E | `e2e/customer-journey.test.ts` | Done |

### Component: which services

Each service is called directly, and the tests check both the response and the data it leaves behind (Postgres rows, Redis keys, queue messages).

| Service | Entry point for tests | What to check | Requirements |
|---|---|---|---|
| admin-api | HTTP `/admin/*` with `X-Admin-Token`; `/v1/usage*` with a customer key | Create and get orgs (default limit, 409 on duplicate name, 404); create keys (format, shown once, only the hash stored); list keys (no secret); idempotent key creation; revoke (keeps first time, deletes the Redis copy); usage paging, time filters and own-org only; daily summary; 401 without the admin token | R1.1–R1.7, R6.1–R6.4, R7.2 |
| billing-service | Publish events to RabbitMQ exchange `usage`, key `usage.recorded` | One record per event; cost formula and rounding; daily total per UTC day; duplicate `event_id` recorded once; broken JSON, bad schema and unknown model go to `usage.dead` without blocking others; retries; `/stats` counters | R5.1–R5.5, R5.10 |
| gateway | Run in the test's process (`InProcessGateway`), with the inference-engine stubbed (`StubInferenceEngine`); HTTP with `Bearer` API key or token | Authentication (missing, malformed, unknown key); request validation (400); unknown model (404); answer format; the text and token counts the model reported, passed on unchanged; `max_tokens` sent to the model (16 by default); streaming events and `[DONE]`; model error (502) and no answer within 10 s (504); rate limit (429, `Retry-After`, headers; models and usage don't count); `x-request-id`; OpenAI error format; one usage event published per answer | R2.1–R2.2, R3.1–R3.8, R4.1–R4.5, R8.1–R8.2 |
| auth-service | HTTP form posts to `/oauth/*` | Token for valid credentials (form and Basic); wrong secret (401 `invalid_client`); scope subset and `invalid_scope`; token claims and 5-minute expiry; revoke always 200 and writes the Redis entry; introspection (active, inactive); JWKS | R2.3–R2.9 |
| inference-engine | HTTP `POST /generate` (internal) | Fake mode: exact word and token counts, `!long`, `finish_reason`, streamed lines; `FAIL_RATE` and `HANG_RATE`; 404 for unknown model. Ollama mode: `/ready` reports it; answers have counts | R3.9 |

### Integration: which connections

Only behaviour that exists because two services interact, and that the happy-path journey doesn't reach. Single-service details (validation, idempotency, the cost formula) stay in component tests.

| Connection | Test | Requirement |
|---|---|---|
| admin-api → gateway (via Redis) | A revoked key is refused on the very next question | R7.1 |
| admin-api → gateway | Revoking one key leaves the org's other keys working | R7.3 |
| auth-service → gateway | A token works; a revoked token gets 401; a read-only token gets 403 when asking | R2.8, R2.10 |
| auth-service → gateway | An expired token gets 401, allowing 30 s of clock difference | R2.6 |
| auth-service → gateway | A token with an invalid signature, the wrong audience or the wrong issuer gets 401 | R2.7 |
| gateway → billing-service | A failed question (502, 504) is not billed | R5.6, R8.4 |
| gateway → billing-service | A rejected question (429) is not billed | R4.4 |
| gateway → billing-service | A streamed answer is billed once, after the stream ends | R5.1, R5.8 |
| gateway → billing-service | With billing stopped, questions still work; all usage appears once it restarts | R5.9 |
| gateway → inference-engine | A normal and a streamed answer go through the real engine (properties only, so they hold with a real model too). Model failures are component tests, with the engine stubbed | R3.1, R3.4–R3.6 |

Expired and tampered tokens are created in the test rather than waited for (a real token lives 5 minutes): signed with the lab's signing key and a past expiry, the wrong audience or the wrong issuer, or signed with the test's own key for the invalid signature.

The billing-stopped row needs a differently configured stack (billing container stopped), so it runs separately, not on every push.

### Contract tests: not now

Contract tests (e.g. Pact) pay off when services are built and released separately and can't be run together before a release. Here everything is in one repo, released together, and the full stack runs locally; a broken usage event already fails the E2E journey (usage never appears). We would add them if:

- a service moves to another team or repo with its own releases. First candidate: the usage event (gateway → billing-service), because a break there causes no error, only wrong invoices;
- external clients depend on the API format (the OpenAI-compatible responses);
- running the full stack in CI becomes too slow.

### Build order

1. Component: admin-api
2. Component: billing-service, through the queue
3. Integration: gateway → billing-service
4. Component: gateway
5. Integration: admin-api → gateway (key revocation)
6. Component: auth-service, then integration: auth-service → gateway
7. Integration: gateway → inference-engine (failure settings)
8. E2E: the customer journey (done), then key cancellation

## 4. Approach per flow

<!-- For each flow: which levels cover it, what data is checked behind the response,
     which edge cases are injected directly. -->

### F1 Onboarding

### F2 Authentication

### F3 Asking a question

### F4 Fair use (rate limits)

### F5 Billing

### F6 Usage reports

### F7 Key cancellation

### F8 Failures

## 5. Test data and environments

<!-- How test data is created, isolated and cleaned up. Local (Compose) vs deployed (kind). -->

## 6. Non-functional testing

<!-- Performance, resilience, security basics. -->

## 7. Automation and CI

<!-- Tools, what runs on each push / nightly / after deploy, what blocks a merge. -->

### How component tests run: today and target

**Today:** each test group starts its own copy of only the services it needs, from `docker-compose.yml` (the one description of every service) with `docker-compose.test.yml` on top (random host ports). `tests/framework/environment/environments.ts` lists the groups and their services; `TestEnvironment` starts and removes the copies with plain `docker compose` (no Testcontainers: the Compose file already describes the stack, and it avoids a dependency with a single maintainer). Every group can run on its own (`npx vitest run --project component-billing-service`), as a per-service pipeline would.

`TEST_ENV` says where the tests run:

| `TEST_ENV` | Runs against | Afterwards | Used by |
|---|---|---|---|
| `local` (default; `npm test`) | the normal stack, fixed ports; started if needed, rebuilt where code changed | left running, to look into its data and logs | developers |
| `ci` (`npm run test:ci`) | each group's own fresh copy of only the services it needs, random ports | removed | the pipeline, and a clean check before pushing |

The outage tests stop services, so they always get a copy of their own, with `local` too (`needsOwnCopy`); the normal stack is never touched. A `stage` value (start nothing, use a deployed environment's addresses) would be the next step, for smoke tests after deployment.

| Group | Services started |
|---|---|
| component-admin-api | Postgres, Redis, admin-api |
| component-billing-service | Postgres, RabbitMQ, billing-service |
| component-gateway | Postgres, Redis, RabbitMQ (the gateway runs in the test's process) |
| component-inference-engine | inference-engine |
| integration, e2e | everything |
| outages | everything, always in a copy of its own, since it stops services |

Integration and end-to-end tests are meant to run in the pull request pipeline, against images built from that pull request; after deployment to stage, only a few end-to-end smoke tests. Preview environments per pull request only pay off once the stack no longer fits in a CI machine.

Within each group, each component test depends only on its own service and storage:

- **Neighbouring services are stubbed.** The gateway, the only service that calls other services, runs in the test's process (`InProcessGateway`) with the inference-engine stubbed by Nock (`StubInferenceEngine`). The real connection is checked by `integration/gateway-inference-engine.test.ts`.
- **Setup goes straight to the database, not through other services.** Gateway and billing tests create their customers in Postgres (`PostgresCustomerService`), storing the API key as admin-api does. The admin-api revocation test writes the gateway's cached copy of the key into Redis itself.
- **Checked:** the gateway and billing component tests pass with admin-api, the gateway container and the inference-engine stopped.

What isn't isolated yet:

- the in-process gateway still points at the real auth-service, used only for access tokens (no gateway component test uses tokens yet);
- within a group, the test files share that group's copy of the storage, kept apart by unique data per test;
- `PostgresCustomerService` copies how admin-api stores keys (hash and 12-character prefix). If admin-api changed it, gateway tests would still pass; the integration and E2E tests, which create customers through admin-api, would catch it.

**Target, once services are released separately:** each service has its own pipeline, run when its code changes.

| Stage | Runs against | Catches | When |
|---|---|---|---|
| Unit | the code, nothing else | logic in single functions | every push |
| Component | the service started **in the test process**; its storage real, in containers (Testcontainers); neighbouring services faked with **Nock**; test data written straight to its database | the service's own behaviour | every push |
| Image smoke test | the service's **built container**, started on its own | image problems: a missing setting, a wrong start command, a missing dependency | every push |
| Integration and E2E | all services deployed together on stage | the services working together; the customer journey | after deployment |
| Outages | stage, with a dependency stopped | resilience (e.g. RabbitMQ down) | nightly |

Why this split:

- **Storage is real, services are faked.** Databases and brokers are hard to fake faithfully; a faked neighbour keeps its bugs out of this service's pipeline.
- **In-process, not against the container.** Faster, easy to debug, and Nock only works inside the service's own process. Running every component test against the container would need a network mock server (WireMock) and would be slower.
- **One smoke test on the image** catches image problems in the pull request, instead of after deployment to stage.

Per service:

| Service | Real (containers) | Faked |
|---|---|---|
| gateway | Redis, Postgres, RabbitMQ | inference-engine, auth-service |
| billing-service | RabbitMQ, Postgres | nothing (setup written straight to Postgres) |
| admin-api | Postgres, Redis | nothing |
| auth-service | Postgres, Redis | nothing |

### Test naming

`describe` names the subject: the service and endpoint, e.g. `gateway: GET /v1/models`. Each `it` states one behaviour in the present tense, without "should":

```
<expected result> when <condition> (<requirement ID>)
```

- `returns 401 when the API key is missing (R2.2)`
- `does not bill the request when the model fails (R5.6)`
- `records the event once when it is delivered twice (R5.5)`

Rules:

- Leave out "when" for the plain case: `returns the models in the OpenAI list format (R3.1)`.
- Use the verb that names what happens: `returns`, `rejects`, `records`, `bills`, `publishes`, `caches`. Use `returns` only for responses.
- Put the expected status code in the name where it is the point: `(401)`, `(429)`.
- End with the requirement ID when there is one, so tests can be traced and searched. Technical tests (caching, headers, side effects) often have none.
- Describe behaviour, not implementation: "lists exactly the models in the catalog", not "queries the models table".

## 8. Release gate

<!-- Entry and exit criteria. -->

## 9. Traceability

Traceability is generated from the tests, not kept by hand, so it can't go stale. The test name is the only source: by the naming standard (section 7) each test ends with the requirement IDs it covers, e.g. `(R2.2, R3.8)`.

**Planned (deferred):** a Claude Code skill that produces `docs/traceability.md` on request:

1. Read every requirement ID and title from `docs/requirements.md`.
2. Run the tests with Vitest's JSON reporter and collect each test's name and result.
3. Match the IDs in test names to requirements.
4. Write a table per requirement: its tests, their level, and status (passing, failing, known bug), plus requirements with no test yet and a summary (e.g. "14 of 51 covered, 1 with a known bug").

A skill rather than a plain script, so it can also judge what a script can't: whether a test really covers its requirement, which gaps matter most, and which requirements are ambiguous.

Uses: the list of uncovered requirements is the test backlog; the summary is input to the release gate (section 8).

## 10. Open questions and assumptions

-

## 11. Progress and backlog

Where testing stands, kept up to date as tests are added. The generated traceability (section 9) will replace the coverage part once it exists.

### Component: gateway

**Done**

| File | Covers |
|---|---|
| `gateway/models.test.ts` | Authentication (4 cases, exact 401 body); list format (known bug: `created` missing); exactly the models in the catalog and exactly `fb-small`, `fb-large`; `x-request-id` echoed and generated; listings don't count towards the rate limit (R4.5) |
| `gateway/chat-completions.test.ts` | Authentication (4 cases, key checked before validation); validation (12 rejected cases with exact error body, 5 accepted boundary values); unknown model (404); answer format; requested model; total = prompt + completion; prompt token count; repeating the last user message; cut at `max_tokens`; `!long`; default `max_tokens` 16; `x-request-id`; rate limit: exactly the limit accepted, 429 with `Retry-After` until the minute ends, accepted again after the reset |
| `gateway/chat-completions-streaming.test.ts` | Errors before streaming come back as JSON (401, 400, 404); one token per event; role in the first event only; `finish_reason` in the last event only (`length`, `stop`); ends with `[DONE]`; streamed text equals the normal answer (known bug: trailing space); usage event with `include_usage`, none without; `x-request-id`; rate limit headers |

**Still to do**

| What | Why | Needs |
|---|---|---|
| One usage event published to RabbitMQ per answer, normal and streamed, with the right org, model and token counts (R5.1) | Billing depends on it; no response shows a wrong event | RabbitMQ helper listening on the `usage` exchange |
| No usage event for rejected questions (400, 404, 429) | Customers mustn't pay for errors | Same helper |
| Authentication side effects: `last_used_at` updated in Postgres; key cached in Redis (`apikey:<hash>`, 60 s) | Technical behaviour; the cache affects how fast a revoked key stops working | Redis helper, `ApiKeyRepository` |

**Smaller items**

- `max_tokens` -1 as a validation case (0 is covered; negative numbers can take a different code path).
- Tests that need `ENGINE_MODE=fake` (exact counts and texts) don't skip themselves when the stack runs on Ollama.
- Two answer tests check the fake model's own rules (repeating the last user message, `!long`), not the gateway's; move them to inference-engine component tests.
- Real streaming: the first event arrives well before the last (catches a gateway or proxy that buffers the whole answer).
- Compatibility test with the official OpenAI SDK against the gateway (R3.1, the way customers use it).

### Findings to report

| Finding | Where | Status |
|---|---|---|
| `/v1/models` items have no `created` field, which OpenAI's format has | gateway | Known bug, `it.fails` |
| Streamed text ends with an extra space (the fake model sends "word " instead of " word") | inference-engine (fake mode) | Known bug, `it.fails` |
| Validation messages are inconsistent: some written by the developers, some zod defaults ("Required", "Number must be greater than or equal to 1"), and only the model limit states the allowed range | gateway | Low priority |
| "Rate limit of 1 requests per minute exceeded": wrong plural | gateway | Low priority |
| **Usage is lost when RabbitMQ is unreachable.** The gateway still answers (fails open, as real systems do), but if publishing the usage event fails it only logs an error: the event is never retried, so the question is never billed. Real metering systems close this gap with a producer retry buffer or outbox, a publish-failure metric with an alert, and a regular reconciliation of answered vs. billed requests | gateway | Risk: lost revenue. Shown by `integration/outages/broker-down.test.ts` (`it.fails`) |
| **A streamed answer given just before the gateway shuts down may never be billed.** For streamed answers the gateway ends the response first and publishes the usage event afterwards (normal answers publish before replying). If the gateway is stopped in that gap, e.g. during a deployment, publishing fails with "channel closed" and the event is lost. Seen in the pipeline logs when a test file stopped its in-process gateway | gateway | Risk: lost revenue. No test yet: the gap is a few milliseconds, so a test would need a way to pause the publish |

### Open questions for the product owner

- R4.3: do rate limit headers belong on every response or only on questions? Today `/v1/models` has none.
- R3.1: say "exactly these models", so an extra model is a defect.
- R3.2: list `model` as required (the gateway already rejects it when missing).
- R3.6: should `stream_options` without `stream: true` be rejected (OpenAI returns 400) or ignored (the gateway's behaviour)?
- R5.10: "retried up to 3 times" is read as 1 attempt + 3 retries (4 attempts in total), with growing pauses (1 s, 5 s, 15 s). Confirm the count and whether pauses are wanted.
- R5.9 covers billing being down, not RabbitMQ. When the broker is down, should questions still be answered (losing or delaying their billing) or refused? If answered, how quickly must the missing usage be recovered?
