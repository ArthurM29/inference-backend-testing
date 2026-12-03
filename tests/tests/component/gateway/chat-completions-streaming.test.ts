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
