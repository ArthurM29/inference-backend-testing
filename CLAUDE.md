# CLAUDE.md

API test framework for the mini inference lab (Vitest + axios, TypeScript ESM). Tests live in `tests/`: framework code in `tests/framework`, tests in `tests/tests/{component,integration,e2e}`. Requirements: `docs/requirements.md`. Strategy: `docs/test-strategy.md`.

## Test standards

1. **Requirements first, where they exist.**
   - A test of product behaviour traces to its ID in `docs/requirements.md` (R1.1, …). Requirements come from the product owner; QA doesn't invent them. If one can be read two ways, raise it as an open question.
   - Technical behaviour often has no product requirement: caching, headers, side effects in Redis or Postgres, API matching the DB. Test it anyway when it matters. Its source is the design (`BUILD_SPEC.md`), a standard (HTTP, OpenAI's format) or the code's documented behaviour; say which in a comment if it isn't obvious.
   - If a technical behaviour affects customers (e.g. a missing header breaks their client), suggest it to the product owner as a requirement.
2. **Right level for each check** (see `docs/test-strategy.md` section 3):
   - Component: one service called directly, with real Redis, Postgres and RabbitMQ. Most tests.
   - Integration: one connection between two services, mostly failure paths.
   - E2E: one or two customer journeys.
   - No contract tests until services are released separately.
3. **E2E tests stay lean.** They check only what crosses services (the answer equals the bill). Field-by-field and single-service checks belong in component tests.
4. **Framework layers.** Tests use the highest layer that fits:
   - Clients: HTTP only, one per caller identity.
   - Services: business steps.
   - Repositories: named database queries.
   - Data factory: valid, unique test data.
   - Schemas: the expected response formats.

   Which layer to call:
   - API checks (status codes, headers, response format, validation): the client, so nothing is hidden.
   - Business scenarios (e2e journeys): services, so the test reads like the story.
   - Setup and preparing steps in any test (creating a customer, asking a question a billing test needs): services.
5. **Tests contain no API payloads, SQL or connection handling.** Payloads are built in services and the factory, SQL lives in repositories, and connections are opened and closed by the framework (`sharedDb()`, closed in `tests/framework/setup.ts`).
6. **Clients**
   - Never throw on 4xx/5xx (`validateStatus: () => true`); the test asserts the status.
   - Every method takes an optional last `config?: AxiosRequestConfig`, so negative tests can change or remove a header (`{ headers: { 'X-Admin-Token': null } }`).
   - Headers that identify the caller go in the constructor.
7. **Services**
   - Take business options, never API payloads (`createCustomer({ requestsPerMinute: 2 })`) and map them explicitly; no spreading options into payloads.
   - Check each step with `expect(status, \`step: ${JSON.stringify(body)}\`)`, so a failed step shows its response.
   - Return business objects in camelCase (`Customer`, `Answer`, `Usage`).
   - Expose only options a test needs.
8. **Test data**
   - Test-owned data (orgs, keys, usage) is created fresh per test or file through services, unique per run.
   - Reference data (models, prices, OAuth clients) is read, never modified.
   - Factory defaults leave server defaults alone (e.g. no rate limit set).
9. **Independent expected values.** The expected result must not come only from the system under test.
   - Response formats are checked against QA-owned zod schemas in `tests/framework/schemas`, written from the requirement (e.g. OpenAI's format), not from `docs/openapi.json`.
   - Comparing the API with the DB is fine, but add a separate check against the requirement itself.
   - Cost and other business rules are calculated in the test, not copied from the code.
10. **One behaviour per test.** Each test fails for one reason. Keep all checks of one rule together (prefer one `toMatchObject` or schema check over many separate `expect`s); use `it.each` for the same behaviour with different inputs.
11. **Test names**
    - `describe` names the service and endpoint (`gateway: GET /v1/models`).
    - `it` is `<expected result> when <condition> (<requirement ID>)`, in the present tense, without "should".
    - Use the verb that names the effect (`returns`, `rejects`, `records`, `bills`, `publishes`).
    - The requirement ID goes at the end, when there is one; technical tests have none.
    - In files with about 6 or more tests, group them with one level of `describe` per concern (e.g. `authentication`, `model list`, `rate limit`), in the order the service checks them (authentication first). Never nest deeper. Setup stays at the top unless a group really needs its own. Small files stay flat.
12. **Exact when the requirement is exact.** If a requirement names a fixed set, check for exactly that set, so unexpected values fail too.
13. **Comparing lists from two systems.** Normalise both sides the same way in the test (e.g. sort both); never rely on each system's own ordering. If order is the requirement, test it separately.
14. **Asynchronous results.** Poll with a timeout (`waitForUsage`), never fixed sleeps. Take dates from the data (the request's UTC day), not from "today".
15. **Known bugs**
    - Mark them with `it.fails` and a comment explaining the bug (and a ticket ID when there is one).
    - Never use `it.skip` for them.
    - Never commit `it.only`.
16. **Real vs fake model.** Exact token counts and answer text are only checked with `ENGINE_MODE=fake`; with a real model, check properties (non-empty, counts add up, billed equals answered).
17. **Naming in code**
    - Business words from the requirements (customer, organization), spelled out, not abbreviated.
    - Methods start with a verb (`createCustomer`, `listModelIds`).
    - Request bodies are `…Payload`; service inputs are `…Options`; types are `interface`.
18. **Configuration** comes from environment variables with local defaults (`GATEWAY_URL`, `ADMIN_URL`, `ADMIN_TOKEN`, `DATABASE_URL`). Real secrets are never committed.
19. **ESM imports** use the `.js` extension (`'./BaseClient.js'`).

## Working with the user

1. Do exactly what is asked. When a standard convention for the layer is left out, say so in one line.
2. Commit only when the user says "commit" (often typed "comit"), and include only what they ask for. Never push.
3. Explain in plain English, business flow first, then the technical side. No Given/When/Then.
4. When asked "should we…?", give a recommendation and wait for a yes before changing code.
