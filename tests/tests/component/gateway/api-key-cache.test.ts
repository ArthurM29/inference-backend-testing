import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { InProcessGateway } from '../../../framework/helpers/InProcessGateway.js';
import { ChatCompletionSchema } from '../../../framework/schemas/ChatCompletionSchema.js';
import { expectToMatchSchema } from '../../../framework/schemas/expectToMatchSchema.js';
import { PostgresApiKeyRepository } from '../../../framework/repositories/PostgresApiKeyRepository.js';
import { RedisApiKeyCacheRepository } from '../../../framework/repositories/RedisApiKeyCacheRepository.js';
import { PostgresCustomerService } from '../../../framework/services/PostgresCustomerService.js';
import { StubInferenceEngine } from '../../../framework/stubs/StubInferenceEngine.js';

// The gateway keeps a copy of each API key in Redis for 60 s, so it doesn't ask Postgres on every question.
// Technical behaviour with no product requirement; source: BUILD_SPEC.md ("Authentication").
// It matters to customers through revocation: a cancelled key must not keep working from this copy (R7.1).
describe('gateway: API key cache in Redis', () => {
  const inferenceEngine = new StubInferenceEngine();
  let gatewayUnderTest: InProcessGateway;

  beforeAll(async () => {
    gatewayUnderTest = await InProcessGateway.start({ inferenceEngineUrl: inferenceEngine.url });
    inferenceEngine.answers(); // an ordinary answer: "one two", 6 + 2 tokens
  });

  afterAll(async () => {
    inferenceEngine.reset();
    await gatewayUnderTest.stop();
  });

  it('caches the API key with its id and organization for 60 seconds when it is first used', async () => {
    const customer = await new PostgresCustomerService().createCustomer(); // a new key, never used yet
    const apiKeyCache = new RedisApiKeyCacheRepository();
    const cachedBefore = await apiKeyCache.findByApiKey(customer.apiKey);

    const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).createChatCompletion(DataFactory.chatCompletion({ max_tokens: 1 }));
    const cachedAfter = await apiKeyCache.findByApiKey(customer.apiKey);

    expect(response.status).toBe(200);
    expect(cachedBefore).toBeNull(); // so the question is what put it there
    expect(cachedAfter?.value).toEqual({
      id: customer.apiKeyId,
      org_id: customer.orgId,
      revoked: false,
    });
    expect(cachedAfter?.secondsUntilExpiry).toBeCloseWithTolerance(60, 3); // a few seconds may pass before we read it
  });

  // Redis deletes the cached copy after 60 s; deleting this key's copy creates the same situation without
  // waiting. Only this key's copy is deleted, never all of Redis: other tests' rate limit counters and
  // revoked tokens live there too.
  it('checks Postgres and caches the API key again when its cached copy has expired', async () => {
    const customer = await new PostgresCustomerService().createCustomer();
    const gateway = new GatewayClient(customer.apiKey, gatewayUnderTest.url);
    const question = DataFactory.chatCompletion({ max_tokens: 1 });
    const apiKeyCache = new RedisApiKeyCacheRepository();

    const firstAnswer = await gateway.createChatCompletion(question); // caches the key
    await apiKeyCache.deleteByApiKey(customer.apiKey); // as if the cached copy had expired
    const cachedAfterExpiry = await apiKeyCache.findByApiKey(customer.apiKey);
    const answerAfterExpiry = await gateway.createChatCompletion(question);
    const cachedAgain = await apiKeyCache.findByApiKey(customer.apiKey);

    expect(firstAnswer.status).toBe(200);
    expect(cachedAfterExpiry).toBeNull(); // so the gateway had to go to Postgres
    expect(answerAfterExpiry.status).toBe(200); // the key is still valid in Postgres
    expect(cachedAgain?.value).toEqual({
      id: customer.apiKeyId,
      org_id: customer.orgId,
      revoked: false,
    });
    expect(cachedAgain?.secondsUntilExpiry).toBeCloseWithTolerance(60, 3); // a fresh 60 s
  });

  // Proves the gateway really uses the cached copy: make Postgres and the cache disagree, and see which
  // one the gateway uses. Also shows the risk: a key revoked without clearing the cache (e.g. straight
  // in the database instead of through admin-api) keeps working until the cached copy expires.
  it('accepts the API key from its cached copy, without checking Postgres, until the cached copy is gone', async () => {
    const customer = await new PostgresCustomerService().createCustomer();
    const gateway = new GatewayClient(customer.apiKey, gatewayUnderTest.url);
    const question = DataFactory.chatCompletion({ max_tokens: 1 });
    const postgresApiKeys = new PostgresApiKeyRepository();
    const redisApiKeyCache = new RedisApiKeyCacheRepository();

    const firstAnswer = await gateway.createChatCompletion(question); // caches the key as not revoked
    await postgresApiKeys.markRevoked(customer.apiKeyId); // only Postgres now says revoked
    const answerFromCache = await gateway.createChatCompletion(question);
    await redisApiKeyCache.deleteByApiKey(customer.apiKey); // as if the cached copy had expired
    const answerFromPostgres = await gateway.createChatCompletion(question);

    expect(firstAnswer.status).toBe(200);
    expect(answerFromCache.status).toBe(200); // accepted: the gateway used the cached copy, which still says not revoked
    expectToMatchSchema(ChatCompletionSchema, answerFromCache.data); // a real answer, not just a status
    expect(answerFromPostgres.status).toBe(401); // the revocation in Postgres was real
    expect(answerFromPostgres.data).toEqual({
      error: { type: 'authentication_error', code: 'invalid_api_key', param: null, message: 'Invalid or revoked API key' },
    });
  });
});
