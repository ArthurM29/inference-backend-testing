import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { parseChatCompletionStream } from '../../../framework/helpers/serverSentEvents.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';

// Streamed answers (stream: true). The gateway writes these responses by hand, separately from
// normal answers, so they get their own tests. Exact counts need ENGINE_MODE=fake.
describe('gateway: POST /v1/chat/completions with stream: true', () => {
  let customer: Customer;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
  });

  // The gateway checks the key, the request and the model before it starts streaming,
  // so these errors must come back as a normal JSON error response, not as a stream.
  describe('errors', () => {
    it.each([
      {
        condition: 'the API key is unknown',
        credential: DataFactory.unknownApiKey(),
        question: DataFactory.chatCompletion(),
        status: 401,
        error: { type: 'authentication_error', code: 'invalid_api_key', param: null, message: 'Invalid or revoked API key' },
      },
      {
        condition: 'messages is an empty list',
        credential: undefined, // the shared customer's key
        question: DataFactory.chatCompletion({ messages: [] }),
        status: 400,
        error: {
          type: 'invalid_request_error',
          code: 'invalid_request',
          param: 'messages',
          message: 'messages: messages must be a non-empty array',
        },
      },
      {
        condition: 'the model does not exist',
        credential: undefined, // the shared customer's key
        question: DataFactory.chatCompletion({ model: 'fb-unknown' }),
        status: 404,
        error: {
          type: 'invalid_request_error',
          code: 'model_not_found',
          param: 'model',
          message: "The model 'fb-unknown' does not exist",
        },
      },
    ])('returns a normal JSON error ($status), not a stream, when $condition (R3.5, R3.8)', async ({ credential, question, status, error }) => {
      const response = await new GatewayClient(credential ?? customer.apiKey).streamChatCompletion(question);

      expect(response.status).toBe(status);
      expect(response.headers['content-type']).toMatch(/^application\/json/);
      expect(JSON.parse(response.data)).toEqual({ error });
    });
  });

  describe('stream format', () => {
    it('streams each token of the answer in its own event (R3.5)', async () => {
      const question = DataFactory.chatCompletion({
        messages: [{ role: 'user', content: 'one two three' }],
        max_tokens: 4, // the answer will be 4 tokens
      });

      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question);
      const { chunks } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks.map((chunk) => chunk.choices[0].delta.content)).toEqual(['one ', 'two ', 'three ', 'one ']);
    });

    it('sends the role assistant in the first event only (R3.5)', async () => {
      const question = DataFactory.chatCompletion({
        messages: [{ role: 'user', content: 'one two three' }],
        max_tokens: 4,
      });

      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question);
      const { chunks } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks[0].choices[0].delta.role).toBe('assistant');
      expect(chunks.slice(1).map((chunk) => chunk.choices[0].delta.role)).toEqual([undefined, undefined, undefined]);
    });

    // Both reasons, because the stream works out finish_reason separately from normal answers.
    it.each([
      {
        condition: 'the answer is cut at max_tokens',
        finishReason: 'length',
        maxTokens: 4, // the model would write 12 words, so it is cut after 4
        expected: [null, null, null, 'length'],
      },
      {
        condition: 'the model finishes on its own',
        finishReason: 'stop',
        maxTokens: 16, // the model writes 12 words and stops before the limit
        expected: [...Array(11).fill(null), 'stop'],
      },
    ])(`sends finish_reason only in the last event, as '$finishReason' when $condition (R3.4, R3.5)`, async ({ maxTokens, expected }) => {
      const question = DataFactory.chatCompletion({
        messages: [{ role: 'user', content: 'one two three' }],
        max_tokens: maxTokens,
      });

      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question);
      const { chunks } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks.map((chunk) => chunk.choices[0].finish_reason)).toEqual(expected);
    });

    it('ends the stream with data: [DONE] (R3.5)', async () => {
      const question = DataFactory.chatCompletion({ messages: [{ role: 'user', content: 'one two three' }] });

      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question);
      const { endsWithDone } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(endsWithDone).toBe(true);
    });

    // A customer must get the same answer whether they stream it or not; the app joins the pieces.
    // Known bug: the fake model sends each word with a space after it ("one ", "two "), so the joined
    // streamed text ends with an extra space. Real models put the space before the word (" two").
    // Remove `.fails` once fixed; Vitest reports this test as failing as soon as it passes.
    it.fails('streams pieces that join into the same text as the normal answer (R3.5)', async () => {
      const question = DataFactory.chatCompletion({ messages: [{ role: 'user', content: 'one two three' }] });
      const gateway = new GatewayClient(customer.apiKey);

      const normalAnswer = await gateway.createChatCompletion(question);
      const streamedAnswer = await gateway.streamChatCompletion(question);
      const streamedText = parseChatCompletionStream(streamedAnswer.data)
        .chunks.map((chunk) => chunk.choices[0].delta.content)
        .join('');

      expect([normalAnswer.status, streamedAnswer.status]).toEqual([200, 200]);
      expect(streamedText).toBe(normalAnswer.data.choices[0].message.content);
    });
  });

  describe('usage', () => {
    it('sends one extra event with empty choices and the token usage just before [DONE] when include_usage is true (R3.6)', async () => {
      const question = DataFactory.chatCompletion({
        messages: [{ role: 'user', content: 'one two three' }],
        max_tokens: 4,
        stream_options: { include_usage: true },
      });

      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question);
      const { chunks, endsWithDone } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks).toHaveLength(4 + 1); // 4 tokens, then the usage event
      expect(chunks.at(-1)).toMatchObject({
        choices: [],
        usage: {
          prompt_tokens: 3 + 3, // 3 words + 3 for the one message (R3.9)
          completion_tokens: 4, // max_tokens
          total_tokens: 6 + 4,
        },
      });
      expect(endsWithDone).toBe(true); // the usage event is the last one before [DONE]
    });

    it.each([
      { condition: 'stream_options is not sent', streamOptions: undefined },
      { condition: 'include_usage is false', streamOptions: { include_usage: false } },
    ])('sends no usage event when $condition (R3.6)', async ({ streamOptions }) => {
      const question = DataFactory.chatCompletion({
        messages: [{ role: 'user', content: 'one two three' }],
        max_tokens: 4,
        stream_options: streamOptions,
      });

      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question);
      const { chunks } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks.filter((chunk) => 'usage' in chunk)).toEqual([]);
    });
  });

  // The gateway writes the headers of a streamed answer by hand, separately from normal answers,
  // so the request ID and rate limit headers are checked again here.
  describe('request ID', () => {
    it('returns the x-request-id the caller sends on a streamed answer (R3.7)', async () => {
      const sent = DataFactory.requestId();

      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': sent },
      });

      expect(response.status).toBe(200);
      expect(response.headers['x-request-id']).toBe(sent);
    });

    it('generates an x-request-id on a streamed answer when the caller sends none (R3.7)', async () => {
      const response = await new GatewayClient(customer.apiKey).streamChatCompletion(DataFactory.chatCompletion());

      expect(response.status).toBe(200);
      expect(response.headers['x-request-id']).toBeTruthy();
    });
  });

  describe('rate limit', () => {
    it('returns the rate limit and remaining questions in the headers of a streamed answer (R4.3)', async () => {
      const lowLimitCustomer = await new AdminService().createCustomer({ requestsPerMinute: 3 });

      const response = await new GatewayClient(lowLimitCustomer.apiKey).streamChatCompletion(DataFactory.chatCompletion());

      expect(response.status).toBe(200);
      expect(response.headers).toMatchObject({ 'x-ratelimit-limit': '3', 'x-ratelimit-remaining': '2' });
    });
  });
});
