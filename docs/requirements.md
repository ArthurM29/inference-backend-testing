# Product requirements

Owner: Product. Source: `BUILD_SPEC.md`. Each requirement has an ID so tests and the test strategy can refer to it.

Terms: an **org** is a customer company. An **API key** is a long-lived secret a customer's app sends with each request. An **access token** is a short-lived pass a customer's program gets from auth-service. Money is in **micro-USD** (1 USD = 1,000,000).

## F1 Onboarding: create an org and an API key

**Actor:** Admin (holds the admin token).
**Why:** A company can start using the API.

- R1.1 An admin can create an org with a unique name and a per-minute request limit (1 to 100,000; default 60).
- R1.2 Creating an org with a name that already exists is rejected (409).
- R1.3 An admin can view an org by its ID. An unknown ID returns 404.
- R1.4 An admin can create an API key for an org. The response contains the full key, in the format `sk-lab-` followed by 32 hex characters. This is the only time the full key is ever shown.
- R1.5 Listing an org's keys shows each key's name, prefix (first 12 characters), dates and status, never the full key or its hash.
- R1.6 Repeating a key-creation request with the same `Idempotency-Key` header within 24 hours returns the original response and does not create a second key.
- R1.7 Admin requests without a valid admin token are rejected (401).

## F2 Authentication

**Actor:** A customer's app or backend program.
**Why:** Only a company's own credentials can use its account and run up its bill.

- R2.1 Every customer request carries `Authorization: Bearer <credential>`, where the credential is an API key or an access token.
- R2.2 A missing or malformed header, or an unknown API key, is rejected (401).
- R2.3 A program can exchange its client ID and secret for an access token (OAuth2 client credentials), sent as form fields or with HTTP Basic auth.
- R2.4 Wrong client credentials are rejected (401, `invalid_client`).
- R2.5 A program may ask for fewer scopes than it has, never more (`invalid_scope`). Without a `scope` parameter it gets all of its scopes.
- R2.6 Access tokens expire after 5 minutes. An expired token is rejected, allowing at most 30 seconds of clock difference.
- R2.7 A token with an invalid signature, the wrong audience or the wrong issuer is rejected (401).
- R2.8 A token can be revoked. A revoked token is rejected from the next request on. The revoke call always returns 200.
- R2.9 A token can be introspected: a valid token returns its details; an expired, revoked or invalid one returns `active: false`.
- R2.10 Asking questions requires an API key, or a token with the `inference:invoke` scope. Reading usage requires an API key, or a token with the `usage:read` scope. Otherwise the request is rejected (403).

## F3 Asking a question

**Actor:** A customer's app.
**Why:** The core product: send a question, get an answer, in the format existing tools understand.

- R3.1 The API is OpenAI-compatible. `GET /v1/models` lists the available models (`fb-small`, `fb-large`). `POST /v1/chat/completions` answers a question.
- R3.2 Invalid requests are rejected (400): `messages` must be a non-empty list; each role must be `system`, `user` or `assistant`; each content must be non-empty text; `max_tokens` must be a whole number from 1 to the model's maximum (256 for `fb-small`, 512 for `fb-large`; default 16); `temperature` must be 0 to 2 (accepted, not used).
- R3.3 Asking for a model that doesn't exist is rejected (404, `model_not_found`).
- R3.4 A successful answer contains the text, a `finish_reason` (`stop`, or `length` if cut short by `max_tokens`) and `usage` with prompt, completion and total tokens, where total = prompt + completion.
- R3.5 With `stream: true`, the answer is sent as server-sent events, one per token. The first chunk includes the role `assistant`; the last content chunk includes `finish_reason`; the stream ends with `data: [DONE]`.
- R3.6 With `stream_options.include_usage: true`, the stream sends one more chunk with empty `choices` and the `usage` before `[DONE]`.
- R3.7 Every response includes an `x-request-id` header. If the caller sends one, the same value is returned.
- R3.8 All errors use the OpenAI error format: `{"error": {"message", "type", "param", "code"}}`.
- R3.9 Lab model behaviour (so results can be checked by hand): one token per word; prompt tokens = all words in all messages + 3 per message. The answer repeats the words of the last user message: 12 words, or `max_tokens` if smaller; with `!long` in the message, exactly `max_tokens` words.

## F4 Fair use (rate limits)

**Actor:** The platform.
**Why:** One busy customer must not slow the service down for others.

- R4.1 Each org may send up to its per-minute limit of questions (seed data: acme 60, globex 20), counted per calendar minute.
- R4.2 A question over the limit is rejected (429, `rate_limit_exceeded`) with a `Retry-After` header giving the seconds until the next minute.
- R4.3 Responses include `x-ratelimit-limit` and `x-ratelimit-remaining`.
- R4.4 The limit is checked before the model is called, so rejected questions never reach the model and are not billed.
- R4.5 Only questions count towards the limit. Listing models and reading usage do not.

## F5 Billing

**Actor:** Finance.
**Why:** Every invoice must be correct: nothing missed, nothing charged twice, the right price.

- R5.1 Every successfully answered question, streamed or not, produces exactly one usage record with: org, credential used, model, prompt/completion/total tokens, whether it was streamed, request time and request ID.
- R5.2 The token counts in the record equal the `usage` returned to the customer.
- R5.3 Cost = total tokens × the model's price per 1,000 tokens ÷ 1,000, rounded up to a whole micro-USD. Prices: `fb-small` 200, `fb-large` 1,500 micro-USD per 1,000 tokens.
- R5.4 Each record is added to the org's daily total for that model and UTC day: request count, tokens and cost.
- R5.5 A usage event delivered more than once is recorded only once.
- R5.6 Rejected and failed questions (4xx, 5xx, timeouts) are not billed.
- R5.7 Usage is recorded shortly after the answer. The customer's response does not wait for it.
- R5.8 For streamed answers, usage is recorded after the stream has finished.
- R5.9 If billing is unavailable, usage events are kept and processed when it is back. None are lost.
- R5.10 An unreadable usage event is set aside (dead-letter queue) and does not block others. An event that fails to save is retried up to 3 times, then set aside.

## F6 Usage reports

**Actor:** A customer.
**Why:** Customers can see and check what they are paying for.

- R6.1 `GET /v1/usage` returns only the caller's own org's usage records, oldest first.
- R6.2 Results can be filtered by time: `from` (inclusive) and `to` (exclusive).
- R6.3 Results come in pages: `limit` 1 to 100 (default 20). Each page says whether there is more and gives a cursor for the next page.
- R6.4 `GET /v1/usage/summary?day=YYYY-MM-DD` returns, for the caller's org and that UTC day, the request count, tokens and cost per model, and the total cost.

## F7 Key cancellation

**Actor:** Admin.
**Why:** A leaked key, or the key of a company that has left, must stop working at once.

- R7.1 An admin can revoke an API key. It is rejected (401) from the very next request on, on every gateway instance.
- R7.2 Revoking a key that is already revoked succeeds and keeps the original revocation time.
- R7.3 Revoking one key does not affect the org's other keys.

## F8 Failures

**Actor:** A customer.
**Why:** When something breaks, the customer gets a clear error and is not charged.

- R8.1 If the model returns an error, the customer gets 502 (`upstream_error`).
- R8.2 If the model doesn't answer within 10 seconds, the customer gets 504.
- R8.3 If a streamed answer breaks part-way, the stream ends with an error event instead of `[DONE]`.
- R8.4 Failed questions are not billed (see R5.6).
- R8.5 If the usage event can't be sent, the customer still gets the answer, and the failure is logged with the request ID.

## Operational requirements

- O1 Every service exposes `GET /health` (the process is alive) and `GET /ready` (its dependencies are reachable; 503 if not).
- O2 Every log line about a request includes its `request_id`, so one request can be followed across services.
- O3 The gateway publishes its API description at `GET /openapi.json`.

## Open questions

- What should be billed when a client disconnects in the middle of a stream? Today nothing is recorded.
- R8.5 means an answer is free if the usage event can't be sent. Is that acceptable, or should it be retried or stored?
- What should happen when Redis is down: refuse all requests, or skip the key cache and rate limit?
- Do rejected (429) questions count towards the limit? Today they do.
- Can a revoked key be restored? Can an org's limit be changed? There is no endpoint for either today.
- How long are usage records kept?
