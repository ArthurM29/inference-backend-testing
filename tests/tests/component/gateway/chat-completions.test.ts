import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { ErrorResponseSchema } from '../../../framework/schemas/ErrorResponseSchema.js';
import { expectToMatchSchema } from '../../../framework/schemas/expectToMatchSchema.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';

describe('gateway: POST /v1/chat/completions', () => {
  let customer: Customer;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
  });

  describe('authentication', () => {
    it.each([
      { condition: 'the Authorization header is missing', authorization: null },
      { condition: 'the header uses Basic instead of Bearer', authorization: 'Basic abc' },
      { condition: 'Bearer has no credential', authorization: 'Bearer' },
      { condition: 'the API key is unknown', authorization: `Bearer ${DataFactory.unknownApiKey()}` },
    ])('returns 401 in the OpenAI error format when $condition (R2.2, R3.8)', async ({ authorization }) => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(DataFactory.chatCompletion(), {
        headers: { Authorization: authorization },
      });

      expect(response.status).toBe(401);
      expectToMatchSchema(ErrorResponseSchema, response.data);
    });

    // Anonymous callers must not learn the API's validation rules.
    it('checks the API key before validating the request (R2.2)', async () => {
      const invalidQuestion = DataFactory.chatCompletion({ messages: [] });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(invalidQuestion, {
        headers: { Authorization: null },
      });

      expect(response.status).toBe(401);
    });
  });
});
