# How the system works

A plain-language tour. For ports, commands and reference tables, see the [README](../README.md).

## The idea in one paragraph

This is a pretend AI company's API. Customers (called **orgs**) send a question, a model answers, and the company records how much each org used so it can bill them. The "model" is fake, but everything around it is real: logins, limits, streaming, the queue and billing.

## The cast

| Service | Its job | Think of it as |
|---|---|---|
| **gateway** (:8080) | The only door customers use for questions. Checks who you are, checks your limit, gets the answer, reports usage. | Reception desk |
| **inference-engine** (:8082) | Produces the answer. Fake: it repeats your words back. | The expert in the back room |
| **auth-service** (:8081) | Hands out short-lived login tokens to customer programs. | Badge office |
| **billing-service** (:8083) | Reads usage reports and writes them into the billing tables. | Accountant |
| **admin-api** (:8084) | Admins create orgs and API keys; customers read their own usage. | Back office |

And three storage pieces:

| Storage | Holds | Think of it as |
|---|---|---|
| **Postgres** | Permanent data: orgs, keys, prices, usage, daily bills. The source of truth. | Filing cabinet |
| **Redis** | Fast, temporary data: cached keys, request counters, cancelled tokens. Everything expires. | Sticky notes |
| **RabbitMQ** | Usage reports on their way from the gateway to the accountant. | Mailbox |

## The life of one request

Org **acme** asks a question with its API key:

```sh
curl -s localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer sk-lab-acme-0000000000000000000001" \
  -H "Content-Type: application/json" \
  -d '{"model":"fb-small","messages":[{"role":"user","content":"hello world"}],"max_tokens":5}'
```

```
 client ──1──▶ gateway ──2──▶ Redis / Postgres   who are you?
                  │    ──3──▶ Redis              under your limit?
                  │    ──4──▶ inference-engine   get the answer
 client ◀──5──────┤
                  └────6──▶ RabbitMQ ──7──▶ billing-service ──▶ Postgres
                                            (a moment later)
```

1. **The request arrives** at the gateway with the API key in the `Authorization` header.
2. **Who are you?** The gateway looks for the key in Redis (`apikey:<hash>`). If it isn't there, it checks Postgres and saves a copy in Redis for 60 seconds, so the next request is faster. Unknown or revoked key → **401**.
3. **Under your limit?** The gateway adds 1 to acme's counter for this minute in Redis (`ratelimit:<org>:<minute>`). acme may send 60 a minute; request 61 gets **429**.
4. **Get the answer.** The gateway asks the inference-engine, which returns `hello world hello world hello` (5 words, because `max_tokens` is 5).
5. **Reply to the customer**, either all at once or word by word (streaming, see below). The reply includes `usage`: 5 prompt tokens + 5 completion tokens = 10.
6. **Report usage.** The gateway drops a small message into RabbitMQ: "acme used 10 tokens of fb-small". It doesn't wait for it to be processed.
7. **Record it for billing.** The billing-service picks up the message, writes one row to `usage_records` and adds to acme's `daily_usage` total. Cost: 10 tokens × 200 micro-USD per 1,000 tokens = 2 micro-USD.

The key point: **the customer gets the answer at step 5, but billing happens at step 7, a moment later.** A test that checks the database right after the response may find nothing yet, so tests must wait and retry.

## Streaming

With `"stream": true`, the gateway sends each word as soon as it's ready instead of waiting for the full answer. The format is called **SSE** (server-sent events): a series of lines starting with `data:`, ending with `data: [DONE]`.

```
data: {"choices":[{"delta":{"role":"assistant","content":"hello "}, ...}]}
data: {"choices":[{"delta":{"content":"world "}, ...}]}
...
data: {"choices":[], "usage":{"prompt_tokens":5,"completion_tokens":5,"total_tokens":10}}
data: [DONE]
```

The usage message is sent only if you ask for it with `"stream_options": {"include_usage": true}`. Billing works the same as for normal requests: one usage report after the stream ends.

## Other journeys

**A program logs in with OAuth** (instead of an API key):
the program sends its `client_id` and secret to auth-service → gets a token valid for 5 minutes → calls the gateway with it. The gateway checks the token's signature and permissions (`scope`). A token without `inference:invoke` gets **403**: "I know who you are, but you're not allowed".

**An admin revokes a key:**
admin-api marks the key revoked in Postgres **and deletes its Redis copy**. Without that second step, the gateway would keep accepting the key for up to 60 seconds from its sticky note.

**A customer checks its usage:**
`GET localhost:8084/v1/usage` with its key → admin-api reads `usage_records` from Postgres, **only for that org**, a page at a time.

## When something goes wrong

| Situation | What happens |
|---|---|
| inference-engine errors | Customer gets **502**. Nothing is billed. |
| inference-engine too slow (10 s) | Customer gets **504**. Nothing is billed. |
| Same usage report delivered twice | Recorded once: each report has a unique `event_id`. |
| Broken usage report | Moved aside to the `usage.dead` queue, so it doesn't block others. |
| billing-service is stopped | Reports wait in RabbitMQ and are processed when it comes back. |

## See it yourself

After `make up`:

| To see | Run |
|---|---|
| The gateway handling requests | `docker compose logs -f gateway` |
| Cached keys and counters | `make redis-cli`, then `KEYS *` |
| Messages flowing | http://localhost:15672 (lab / lab) → Queues → `usage.events` |
| The billing rows | `make psql`, then `select * from usage_records order by id desc limit 5;` |
| Daily totals | `make psql`, then `select * from daily_usage;` |

Tip: send a request with your own ID, `-H "x-request-id: my-test-1"`, then search for `my-test-1` in the logs and in `usage_records` to follow it end to end.

## Words used here

- **Org**: a customer company. Each has its own keys, limits and usage.
- **Token**: a unit of text. Here, one word = one token; each message also costs 3 extra.
- **API key**: a long-lived password for a program, starting with `sk-`.
- **JWT / OAuth token**: a short-lived, signed pass from auth-service.
- **401 vs 403**: 401 = we don't know who you are; 403 = we know, but you're not allowed.
- **Cache**: a fast temporary copy (Redis) of data whose real home is Postgres.
- **Queue**: a waiting line of messages (RabbitMQ) between two services.
- **Eventually consistent**: correct after a short delay, not instantly.
