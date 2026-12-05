import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { InProcessGateway } from '../../../framework/helpers/InProcessGateway.js';
import { parseChatCompletionStream } from '../../../framework/helpers/serverSentEvents.js';
import type { Customer } from '../../../framework/services/AdminService.js';
import { PostgresCustomerService } from '../../../framework/services/PostgresCustomerService.js';
import { StubInferenceEngine } from '../../../framework/stubs/StubInferenceEngine.js';

// Streamed answers (stream: true). The gateway writes these responses by hand, separately from
// normal answers, so they get their own tests.
describe('gateway: POST /v1/chat/completions with stream: true', () => {
  const inferenceEngine = new StubInferenceEngine();
  let gatewayUnderTest: InProcessGateway;
  let customer: Customer;

  beforeAll(async () => {
    gatewayUnderTest = await InProcessGateway.start({ inferenceEngineUrl: inferenceEngine.url });
    customer = await new PostgresCustomerService().createCustomer();
  });

  beforeEach(() => {
    inferenceEngine.answers(); // an ordinary answer: "one two", 6 + 2 tokens
  });

  afterAll(async () => {
    inferenceEngine.reset();
    await gatewayUnderTest.stop();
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
      const response = await new GatewayClient(credential ?? customer.apiKey, gatewayUnderTest.url).streamChatCompletion(question);

      expect(response.status).toBe(status);
      expect(response.headers['content-type']).toMatch(/^application\/json/);
      expect(JSON.parse(response.data)).toEqual({ error });
    });
  });

  describe('stream format', () => {
    it('streams each word of the answer in its own event (R3.5)', async () => {
      inferenceEngine.answers({ text: 'one two three four' });

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(DataFactory.chatCompletion());
      const { chunks } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks.map((chunk) => chunk.choices[0].delta.content)).toEqual(['one', ' two', ' three', ' four']);
    });

    it('sends the role assistant in the first event only (R3.5)', async () => {
      inferenceEngine.answers({ text: 'one two three four' });

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(DataFactory.chatCompletion());
      const { chunks } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks.map((chunk) => chunk.choices[0].delta.role)).toEqual(['assistant', undefined, undefined, undefined]);
    });

    // Both reasons, because the stream works out where finish_reason goes separately from normal answers.
    it.each([{ finishReason: 'length' as const }, { finishReason: 'stop' as const }])(
      `sends finish_reason only in the last event, as the model reported it ('$finishReason') (R3.4, R3.5)`,
      async ({ finishReason }) => {
        inferenceEngine.answers({ text: 'one two three four', finishReason });

        const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(DataFactory.chatCompletion());
        const { chunks } = parseChatCompletionStream(response.data);

        expect(response.status).toBe(200);
        expect(chunks.map((chunk) => chunk.choices[0].finish_reason)).toEqual([null, null, null, finishReason]);
      },
    );

    it('ends the stream with data: [DONE] (R3.5)', async () => {
      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(DataFactory.chatCompletion());
      const { endsWithDone } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(endsWithDone).toBe(true);
    });

    // A customer must get the same answer whether they stream it or not; the app joins the pieces.
    // The engine's own streaming bug (a space after each word) is tracked in inference-engine/generate.test.ts.
    it('streams pieces that join into the same text as the normal answer (R3.5)', async () => {
      inferenceEngine.answers({ text: 'Paris is the capital' });
      const question = DataFactory.chatCompletion();
      const gateway = new GatewayClient(customer.apiKey, gatewayUnderTest.url);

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
    it('sends one extra event with empty choices and the token usage the model reported, just before [DONE], when include_usage is true (R3.6)', async () => {
      inferenceEngine.answers({ text: 'one two three four', promptTokens: 7, completionTokens: 4 });
      const question = DataFactory.chatCompletion({ stream_options: { include_usage: true } });

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(question);
      const { chunks, endsWithDone } = parseChatCompletionStream(response.data);

      expect(response.status).toBe(200);
      expect(chunks).toHaveLength(4 + 1); // 4 words, then the usage event
      expect(chunks.at(-1)).toMatchObject({
        choices: [],
        usage: { prompt_tokens: 7, completion_tokens: 4, total_tokens: 7 + 4 },
      });
      expect(endsWithDone).toBe(true); // the usage event is the last one before [DONE]
    });

    it.each([
      { condition: 'stream_options is not sent', streamOptions: undefined },
      { condition: 'include_usage is false', streamOptions: { include_usage: false } },
    ])('sends no usage event when $condition (R3.6)', async ({ streamOptions }) => {
      const question = DataFactory.chatCompletion({ stream_options: streamOptions });

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(question);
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

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': sent },
      });

      expect(response.status).toBe(200);
      expect(response.headers['x-request-id']).toBe(sent);
    });

    it('generates an x-request-id on a streamed answer when the caller sends none (R3.7)', async () => {
      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(DataFactory.chatCompletion());

      expect(response.status).toBe(200);
      expect(response.headers['x-request-id']).toBeTruthy();
    });
  });

  describe('rate limit', () => {
    it('returns the rate limit and remaining questions in the headers of a streamed answer (R4.3)', async () => {
      const lowLimitCustomer = await new PostgresCustomerService().createCustomer({ requestsPerMinute: 3 });

      const response = await new GatewayClient(lowLimitCustomer.apiKey, gatewayUnderTest.url).streamChatCompletion(DataFactory.chatCompletion());

      expect(response.status).toBe(200);
      expect(response.headers).toMatchObject({ 'x-ratelimit-limit': '3', 'x-ratelimit-remaining': '2' });
    });
  });
});
