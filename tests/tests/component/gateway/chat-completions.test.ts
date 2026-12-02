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

  describe('validation', () => {
    it.each([
      { condition: 'model is missing', question: DataFactory.chatCompletion({ model: undefined }) },
      { condition: 'model is empty', question: DataFactory.chatCompletion({ model: '' }) },
      { condition: 'messages is missing', question: DataFactory.chatCompletion({ messages: undefined }) },
      { condition: 'messages is an empty list', question: DataFactory.chatCompletion({ messages: [] }) },
      {
        condition: 'a role is not system, user or assistant',
        // @ts-expect-error: invalid role on purpose
        question: DataFactory.chatCompletion({ messages: [{ role: 'bot', content: 'Hello' }] }),
      },
      { condition: "a message's content is empty", question: DataFactory.chatCompletion({ messages: [{ role: 'user', content: '' }] }) },
      { condition: 'max_tokens is 0, below the minimum', question: DataFactory.chatCompletion({ max_tokens: 0 }) },
      { condition: 'max_tokens is 257, above the fb-small maximum', question: DataFactory.chatCompletion({ model: 'fb-small', max_tokens: 257 }) },
      { condition: 'max_tokens is 513, above the fb-large maximum', question: DataFactory.chatCompletion({ model: 'fb-large', max_tokens: 513 }) },
      { condition: 'max_tokens is 1.5, not a whole number', question: DataFactory.chatCompletion({ max_tokens: 1.5 }) },
      { condition: 'temperature is 2.1, above the maximum', question: DataFactory.chatCompletion({ temperature: 2.1 }) },
      { condition: 'temperature is -0.1, below the minimum', question: DataFactory.chatCompletion({ temperature: -0.1 }) },
    ])('returns 400 in the OpenAI error format when $condition (R3.2, R3.8)', async ({ question }) => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question);

      expect(response.status).toBe(400);
      expectToMatchSchema(ErrorResponseSchema, response.data);
    });

    it.each([
      { condition: 'max_tokens is 1, the minimum', question: DataFactory.chatCompletion({ max_tokens: 1 }) },
      { condition: 'max_tokens is 256, the fb-small maximum', question: DataFactory.chatCompletion({ model: 'fb-small', max_tokens: 256 }) },
      { condition: 'max_tokens is 512, the fb-large maximum', question: DataFactory.chatCompletion({ model: 'fb-large', max_tokens: 512 }) },
      { condition: 'temperature is 0, the minimum', question: DataFactory.chatCompletion({ temperature: 0 }) },
      { condition: 'temperature is 2, the maximum', question: DataFactory.chatCompletion({ temperature: 2 }) },
    ])('accepts the question when $condition (R3.2)', async ({ question }) => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question);

      expect(response.status).toBe(200);
    });
  });
});
