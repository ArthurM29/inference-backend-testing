import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { InProcessGateway } from '../../../framework/helpers/InProcessGateway.js';
import { PostgresModelRepository } from '../../../framework/repositories/PostgresModelRepository.js';
import { expectToMatchSchema } from '../../../framework/schemas/expectToMatchSchema.js';
import { ModelListSchema } from '../../../framework/schemas/ModelListSchema.js';
import type { Customer } from '../../../framework/services/AdminService.js';
import { PostgresCustomerService } from '../../../framework/services/PostgresCustomerService.js';
import { StubInferenceEngine } from '../../../framework/stubs/StubInferenceEngine.js';

describe('gateway: GET /v1/models', () => {
  const modelsInDb = new PostgresModelRepository();
  const inferenceEngine = new StubInferenceEngine();
  let gatewayUnderTest: InProcessGateway;
  let customer: Customer;

  beforeAll(async () => {
    gatewayUnderTest = await InProcessGateway.start({ inferenceEngineUrl: inferenceEngine.url });
    inferenceEngine.answers(); // an ordinary answer: "one two", 6 + 2 tokens
    customer = await new PostgresCustomerService().createCustomer();
  });

  afterAll(async () => {
    inferenceEngine.reset();
    await gatewayUnderTest.stop();
  });

  describe('authentication', () => {
    it.each([
      { condition: 'the Authorization header is missing', authorization: null, message: 'Missing Authorization header' },
      { condition: 'the header uses Basic instead of Bearer', authorization: 'Basic abc', message: 'Authorization header must be "Bearer <credential>"' },
      { condition: 'Bearer has no credential', authorization: 'Bearer', message: 'Authorization header must be "Bearer <credential>"' },
      { condition: 'the API key is unknown', authorization: `Bearer ${DataFactory.unknownApiKey()}`, message: 'Invalid or revoked API key' },
    ])('returns 401 in the OpenAI error format when $condition (R2.2, R3.8)', async ({ authorization, message }) => {
      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).listModels({ headers: { Authorization: authorization } });

      expect(response.status).toBe(401);
      expect(response.data).toEqual({
        error: { type: 'authentication_error', code: 'invalid_api_key', param: null, message },
      });
    });
  });

  describe('model list', () => {
    // Known bug: the gateway omits `created` on each model, which the OpenAI format requires.
    // Remove `.fails` once the gateway returns it; Vitest reports this test as failing as soon as it passes.
    it.fails('returns the models in the OpenAI list format (R3.1)', async () => {
      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).listModels();

      expect(response.status).toBe(200);
      expectToMatchSchema(ModelListSchema, response.data);
    });

    it('lists exactly the models in the catalog', async () => {
      const idsInDb = await modelsInDb.listModelIds();

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).listModels();
      const idsInApi = response.data.data.map((m) => m.id);

      expect(response.status).toBe(200);
      expect(idsInApi.sort()).toEqual(idsInDb.sort()); // same set; order doesn't matter
    });

    it('lists exactly fb-small and fb-large (R3.1)', async () => {
      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).listModels();

      expect(response.status).toBe(200);
      expect(response.data.data.map((m) => m.id).sort()).toEqual(['fb-large', 'fb-small']);
    });
  });

  describe('request ID', () => {
    it('returns the x-request-id the caller sends (R3.7)', async () => {
      const sent = DataFactory.requestId();

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).listModels({ headers: { 'x-request-id': sent } });

      expect(response.headers['x-request-id']).toBe(sent);
    });

    it('generates an x-request-id when the caller sends none (R3.7)', async () => {
      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).listModels();

      expect(response.headers['x-request-id']).toBeTruthy();
    });
  });

  describe('rate limit', () => {
    it('does not count model listings towards the rate limit (R4.5)', async () => {
      const lowLimitCustomer = await new PostgresCustomerService().createCustomer({ requestsPerMinute: 2 });
      const gateway = new GatewayClient(lowLimitCustomer.apiKey, gatewayUnderTest.url);

      for (let i = 0; i < 5; i++) {
        expect((await gateway.listModels()).status).toBe(200);
      }

      // If the listings had counted, the limit of 2 would be used up and these would get 429.
      const question = DataFactory.chatCompletion({ max_tokens: 5 });
      const first = await gateway.createChatCompletion(question);
      const second = await gateway.createChatCompletion(question);

      expect([first.status, second.status]).toEqual([200, 200]);
      expect(first.headers['x-ratelimit-remaining']).toBe('1');
    });
  });
});
