import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { ChatCompletionSchema } from '../../../framework/schemas/ChatCompletionSchema.js';
import { expectToMatchSchema } from '../../../framework/schemas/expectToMatchSchema.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';

describe('gateway: POST /v1/chat/completions', () => {
  let customer: Customer;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
  });

  describe('authentication', () => {
    it.each([
      { condition: 'the Authorization header is missing', authorization: null, message: 'Missing Authorization header' },
      { condition: 'the header uses Basic instead of Bearer', authorization: 'Basic abc', message: 'Authorization header must be "Bearer <credential>"' },
      { condition: 'Bearer has no credential', authorization: 'Bearer', message: 'Authorization header must be "Bearer <credential>"' },
      { condition: 'the API key is unknown', authorization: `Bearer ${DataFactory.unknownApiKey()}`, message: 'Invalid or revoked API key' },
    ])('returns 401 in the OpenAI error format when $condition (R2.2, R3.8)', async ({ authorization, message }) => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(DataFactory.chatCompletion(), {
        headers: { Authorization: authorization },
      });

      expect(response.status).toBe(401);
      expect(response.data).toEqual({
        error: { type: 'authentication_error', code: 'invalid_api_key', param: null, message },
      });
    });

    // Anonymous callers must not learn the API's validation rules.
    it('checks the API key before validating the request (R2.2)', async () => {
      const invalidQuestion = DataFactory.chatCompletion({ messages: [] });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(invalidQuestion, {
        headers: { Authorization: null },
      });

      expect(response.status).toBe(401);
      expect(response.data).toEqual({
        error: { type: 'authentication_error', code: 'invalid_api_key', param: null, message: 'Missing Authorization header' },
      });
    });
  });

  describe('validation', () => {
    it.each([
      {
        condition: 'model is missing',
        question: DataFactory.chatCompletion({ model: undefined }),
        param: 'model', message: 'model: model is required',
      },
      {
        condition: 'model is empty',
        question: DataFactory.chatCompletion({ model: '' }),
        param: 'model', message: 'model: String must contain at least 1 character(s)',
      },
      {
        condition: 'messages is missing',
        question: DataFactory.chatCompletion({ messages: undefined }),
        param: 'messages', message: 'messages: Required',
      },
      {
        condition: 'messages is an empty list',
        question: DataFactory.chatCompletion({ messages: [] }),
        param: 'messages', message: 'messages: messages must be a non-empty array',
      },
      {
        condition: 'a role is not system, user or assistant',
        // @ts-expect-error: invalid role on purpose
        question: DataFactory.chatCompletion({ messages: [{ role: 'bot', content: 'Hello' }] }),
        param: 'messages.0.role',
        message: "messages.0.role: Invalid enum value. Expected 'system' | 'user' | 'assistant', received 'bot'",
      },
      {
        condition: "a message's content is empty",
        question: DataFactory.chatCompletion({ messages: [{ role: 'user', content: '' }] }),
        param: 'messages.0.content', message: 'messages.0.content: content must be a non-empty string',
      },
      {
        condition: 'max_tokens is 0, below the minimum',
        question: DataFactory.chatCompletion({ max_tokens: 0 }),
        param: 'max_tokens', message: 'max_tokens: Number must be greater than or equal to 1',
      },
      {
        condition: 'max_tokens is 257, above the fb-small maximum',
        question: DataFactory.chatCompletion({ model: 'fb-small', max_tokens: 257 }),
        param: 'max_tokens', message: 'max_tokens must be between 1 and 256 for fb-small',
      },
      {
        condition: 'max_tokens is 513, above the fb-large maximum',
        question: DataFactory.chatCompletion({ model: 'fb-large', max_tokens: 513 }),
        param: 'max_tokens', message: 'max_tokens must be between 1 and 512 for fb-large',
      },
      {
        condition: 'max_tokens is 1.5, not a whole number',
        question: DataFactory.chatCompletion({ max_tokens: 1.5 }),
        param: 'max_tokens', message: 'max_tokens: Expected integer, received float',
      },
      {
        condition: 'temperature is 2.1, above the maximum',
        question: DataFactory.chatCompletion({ temperature: 2.1 }),
        param: 'temperature', message: 'temperature: Number must be less than or equal to 2',
      },
      {
        condition: 'temperature is -0.1, below the minimum',
        question: DataFactory.chatCompletion({ temperature: -0.1 }),
        param: 'temperature', message: 'temperature: Number must be greater than or equal to 0',
      },
    ])('returns 400 in the OpenAI error format when $condition (R3.2, R3.8)', async ({ question, param, message }) => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question);

      expect(response.status).toBe(400);
      expect(response.data).toEqual({ error: { type: 'invalid_request_error', code: 'invalid_request', param, message } });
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

  describe('model', () => {
    it('returns 404 model_not_found when the model does not exist (R3.3, R3.8)', async () => {
      const question = DataFactory.chatCompletion({ model: 'fb-unknown' });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question);

      expect(response.status).toBe(404);
      expect(response.data).toEqual({
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          param: 'model',
          message: "The model 'fb-unknown' does not exist",
        },
      });
    });
  });

  describe('answer', () => {
    it('returns the answer in the OpenAI chat completion format (R3.1, R3.4)', async () => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(DataFactory.chatCompletion());

      expect(response.status).toBe(200);
      expectToMatchSchema(ChatCompletionSchema, response.data);
    });

    // Both models, so an answer that always comes from one of them fails.
    it.each(['fb-small', 'fb-large'])('answers with %s when it is requested (R3.1)', async (model) => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(DataFactory.chatCompletion({ model }));

      expect(response.status).toBe(200);
      expect(response.data.model).toBe(model);
    });

    it('counts total tokens as prompt plus completion (R3.4)', async () => {
      const response = await new GatewayClient(customer.apiKey).createChatCompletion(DataFactory.chatCompletion());
      const { prompt_tokens, completion_tokens, total_tokens } = response.data.usage;

      expect(response.status).toBe(200);
      expect(total_tokens).toBe(prompt_tokens + completion_tokens);
    });

    // The exact counts and texts below follow the lab model rules (R3.9) and need ENGINE_MODE=fake.

    it('counts prompt tokens as all words plus 3 per message (R3.9)', async () => {
      const conversation = DataFactory.chatCompletion({
        messages: [
          { role: 'system', content: 'You are a concise assistant.' }, // 5 words
          { role: 'user', content: 'Pick a number' }, // 3 words
          { role: 'assistant', content: 'Seventeen' }, // 1 word
          { role: 'user', content: 'Double it please' }, // 3 words
        ],
      });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(conversation);

      expect(response.status).toBe(200);
      expect(response.data.usage.prompt_tokens).toBe(12 + 4 * 3); // 12 words + 3 for each of the 4 messages
    });

    it('repeats the last user message up to 12 words and stops (R3.4, R3.9)', async () => {
      const conversation = DataFactory.chatCompletion({
        messages: [
          { role: 'user', content: 'red green blue' },
          { role: 'assistant', content: 'ok' },
          { role: 'user', content: 'one two three four five' },
        ],
      });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(conversation);

      expect(response.status).toBe(200);
      expect(response.data).toMatchObject({
        choices: [{ message: { content: 'one two three four five one two three four five one two' }, finish_reason: 'stop' }],
        usage: { completion_tokens: 12 },
      });
    });

    it('cuts the answer at max_tokens with finish_reason length (R3.4, R3.9)', async () => {
      const question = DataFactory.chatCompletion({
        messages: [{ role: 'user', content: 'one two three four five six seven' }],
        max_tokens: 5,
      });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question);

      expect(response.status).toBe(200);
      expect(response.data).toMatchObject({
        choices: [{ message: { content: 'one two three four five' }, finish_reason: 'length' }],
        usage: { completion_tokens: 5 },
      });
    });

    it('writes exactly max_tokens words when the message contains !long (R3.9)', async () => {
      const question = DataFactory.chatCompletion({
        messages: [{ role: 'user', content: 'alpha beta !long' }],
        max_tokens: 20,
      });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question);

      expect(response.status).toBe(200);
      expect(response.data).toMatchObject({
        choices: [{ message: { content: 'alpha beta '.repeat(10).trim() }, finish_reason: 'length' }],
        usage: { completion_tokens: 20 },
      });
    });

    it('uses 16 as max_tokens when none is given (R3.2)', async () => {
      const question = DataFactory.chatCompletion({ messages: [{ role: 'user', content: 'alpha beta !long' }] });

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question);

      expect(response.status).toBe(200);
      expect(response.data.usage.completion_tokens).toBe(16); // !long writes exactly max_tokens words
    });
  });
});
