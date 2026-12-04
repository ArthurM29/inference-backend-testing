# The architecture, simply

## 1. What the business does

A company rents out AI models. A customer sends a question, a model answers, and the company **charges per word** (per token).

So the system has three jobs:

1. **Let the right customers in**, and only as much as they've paid for.
2. **Answer** the question.
3. **Count** what each customer used, so they can be billed correctly.

Almost everything worth testing is about jobs 1 and 3. The model itself is fake here.

## 2. The people

| Who | What they do |
|---|---|
| **Admin** (the company's staff) | creates customers and gives them API keys |
| **Customer** (a company, called an *org* in the code) | asks questions, then looks at its usage and bill |

## 3. The five services

Think of an office.

| Service | Office role | Its one job |
|---|---|---|
| **gateway** | reception desk | The only door for questions. Checks who you are, checks your limit, gets the answer, reports the usage. |
| **inference-engine** | the expert in the back room | Writes the answer. Only the gateway talks to it. |
| **billing-service** | accountant | Reads the usage reports and writes them into the books. Customers never talk to it. |
| **admin-api** | back office | Admins create customers and keys here; customers read their usage here. |
| **auth-service** | badge office | Gives customer *programs* a short-lived pass (a token), as an alternative to an API key. |

## 4. The three storage pieces

| Storage | Office equivalent | What's in it | Main point |
|---|---|---|---|
| **Postgres** | filing cabinet | customers, keys, prices, usage records, daily totals | **the truth**: permanent |
| **Redis** | sticky notes | copies of keys (60 s), request counters per minute, cancelled tokens | **fast and temporary**: everything expires |
| **RabbitMQ** | internal mailbox | usage reports travelling from reception to the accountant | **delivers later**: the sender doesn't wait |

## 5. The picture

```
                     ┌─────────────── admin-api ◀── admin: create customer, key
                     │                    ▲     ◀── customer: "what did I use?"
                     │                    │ reads
                     ▼                    │
 customer ──▶ gateway ──── question ───▶ inference-engine
               │  │                       │
               │  └─ checks ──▶ Redis     │
               │     (key copy, counter)  │
               │                          │
               └─ usage report ─▶ RabbitMQ ─▶ billing-service ─▶ Postgres
                                                  (writes)       (reads ▲ admin-api)
```

**One rule worth remembering:** billing **writes** the usage, admin-api **reads** it. They never call each other; they share the same tables in Postgres.

## 6. Three journeys

### Journey A: a new customer (setup)

1. The admin asks **admin-api** to create a customer, with a limit of e.g. 60 questions a minute.
2. The admin asks for an API key. The customer gets the key **once** (`sk-lab-…`); Postgres keeps only a fingerprint (hash) of it.

### Journey B: asking a question (the main one)

The customer sends a question with its key to the **gateway**. The gateway does four things, in this order:

1. **Who are you?**
   - It looks for the key on a **sticky note** (Redis) first.
   - No note? It checks the **filing cabinet** (Postgres), then writes a note that lasts 60 s.
   - Unknown or revoked key → **401**.
2. **Are you under your limit?**
   - Redis counts this customer's questions in the current minute.
   - Over the limit → **429**, and the model is never called.
3. **Get the answer.**
   - The gateway asks the **inference-engine** and gives the answer to the customer, either all at once or **streamed** word by word.
   - The engine fails → **502**; too slow (over 10 s) → **504**.
4. **Report the usage.**
   - After the answer is finished, the gateway drops **one** report in the **mailbox** (RabbitMQ): "customer X used 13 tokens of fb-small".
   - The customer **doesn't wait** for this.

Then, separately, the **accountant** (billing):

5. takes the report out of the mailbox,
6. calculates the cost (tokens × price, rounded up),
7. writes **one usage record** and adds it to the customer's **daily total**, both in Postgres, in one step.

### Journey C: the customer checks the bill

The customer asks **admin-api**:
- `GET /v1/usage`: every question, one record each.
- `GET /v1/usage/summary?day=…`: the daily totals per model.

admin-api only reads what billing wrote.

## 7. Why the mailbox?

Why doesn't the gateway just write to Postgres itself?

- **Speed:** the customer gets the answer without waiting for the books.
- **Resilience:** if billing is down, reports wait in the mailbox and are processed when it's back. Nothing is lost.

The cost is that billing happens **a little later**, and the mailbox can deliver the same report **twice**. So billing must recognise a repeat by its id and count it only once.

## 8. What can go wrong, and what the system does

This is the part QA cares most about.

| What goes wrong | What should happen | Status |
|---|---|---|
| the same report arrives twice | billed once | ✅ works |
| billing is down | reports wait, billed later | ✅ works |
| a broken report (not JSON, a missing field, an unknown model) | goes to the **dead-letter queue** (a "problems" box) with the reason; the others carry on | ✅ works (we added the reason) |
| a temporary error while saving (e.g. database down) | tried again after 1 s, 5 s and 15 s; then the dead-letter queue | ✅ works (we added the pauses) |
| **RabbitMQ (the mailbox) is down** | the customer still gets the answer, but **the report is lost**: the answer is free | ❌ **known bug**, revenue loss |
| a key is revoked | rejected from the very next question, because the admin also deletes the sticky note | ✅ works |
| a customer goes over its limit | 429, not billed, model not called | ✅ works |

## 9. One question at three test levels

The same journey B, tested three ways:

| Level | What we check | Example |
|---|---|---|
| **Component** (one service on its own) | each service does its own step right | the gateway publishes a correct report; billing turns a report into the right record and cost |
| **Integration** (two services together) | the handover between them, mostly when it fails | RabbitMQ down: is the usage lost? A revoked key: does the gateway see it? |
| **E2E** (the whole chain, as a customer) | the promise to the customer: **what you were answered is what you're billed** | ask a few questions, then compare the answers' tokens with the bill |

## 10. Words to know

| Word | Meaning |
|---|---|
| **token** | roughly one word; the unit everything is counted and charged by |
| **API key** | a long-lived password for a customer |
| **access token (JWT)** | a 5-minute pass from the auth-service, for customer programs |
| **cache** | a fast temporary copy (the sticky notes in Redis) |
| **queue** | the mailbox: messages wait there until someone takes them |
| **dead-letter queue** | the "problems" box for messages that can't be processed |
| **idempotent** | doing it twice has the same effect as doing it once |
| **at-least-once** | the mailbox promises every message arrives, but maybe twice |
