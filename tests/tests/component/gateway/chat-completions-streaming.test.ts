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
});
