import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../framework/data/DataFactory.js';
import { parseChatCompletionStream } from '../../framework/helpers/serverSentEvents.js';
import { ChatCompletionSchema } from '../../framework/schemas/ChatCompletionSchema.js';
import { expectToMatchSchema } from '../../framework/schemas/expectToMatchSchema.js';
import { AdminService, type Customer } from '../../framework/services/AdminService.js';

// The gateway's component tests stub the inference-engine, so these check that the real two understand
// each other: the gateway's request, the engine's answer and its stream format. Properties only, so they
// hold with the fake model and a real one alike (ENGINE_MODE=fake or ollama).
describe('gateway → inference-engine', () => {
  let customer: Customer;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
  });

  it("answers a question with the real engine's text and token counts (R3.1, R3.4)", async () => {
    const response = await new GatewayClient(customer.apiKey).createChatCompletion(DataFactory.chatCompletion());

    expect(response.status).toBe(200);
    expectToMatchSchema(ChatCompletionSchema, response.data);
    expect(response.data.choices[0].message.content).not.toBe('');
    expect(response.data.usage.total_tokens).toBe(response.data.usage.prompt_tokens + response.data.usage.completion_tokens);
  });

  it("streams the real engine's answer word by word, ending with its token usage and [DONE] (R3.5, R3.6)", async () => {
    const question = DataFactory.chatCompletion({ stream_options: { include_usage: true } });

    const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question);
    const { chunks, endsWithDone } = parseChatCompletionStream(response.data);
    const wordEvents = chunks.slice(0, -1);
    const usageEvent = chunks.at(-1);

    expect(response.status).toBe(200);
    expect(endsWithDone).toBe(true);
    expect(wordEvents).toHaveLength(usageEvent?.usage?.completion_tokens ?? -1); // one event per token the engine counted
  });
});
