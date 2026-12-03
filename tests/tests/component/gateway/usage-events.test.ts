import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { parseChatCompletionStream } from '../../../framework/helpers/serverSentEvents.js';
import { sharedUsageEventListener, type UsageEventListener } from '../../../framework/helpers/UsageEventListener.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';
import { log } from 'console';

// After answering, the gateway publishes a usage event to RabbitMQ; billing-service turns it into the bill.
// These tests read a copy of the events, so they check what the gateway sends, not what billing does with it.
describe('gateway: usage events published to RabbitMQ', () => {
  let customer: Customer;
  let usageEvents: UsageEventListener;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
    usageEvents = await sharedUsageEventListener(); // listening before any question is sent
  });

  it('publishes one usage event per answer, with the customer, the model and the token counts of the answer (R5.1)', async () => {
    const requestId = DataFactory.requestId(); // to find this question's event among all others

    const question = DataFactory.chatCompletion({ model: 'fb-large' }); // not the default, so a stuck default model fails

    const response = await new GatewayClient(customer.apiKey).createChatCompletion(question, {
      headers: { 'x-request-id': requestId },
    });
    const events = await usageEvents.waitForEventsOfRequest(requestId);

    expect(response.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      org_id: customer.orgId,
      credential_type: 'api_key',
      model: question.model,
      prompt_tokens: response.data.usage.prompt_tokens,
      completion_tokens: response.data.usage.completion_tokens,
      total_tokens: response.data.usage.total_tokens,
      stream: false,
    });
  });

  it('publishes one usage event for a streamed answer, with the token counts the stream reports (R5.1)', async () => {
    const requestId = DataFactory.requestId();
    const question = DataFactory.chatCompletion({
      model: 'fb-large',
      stream_options: { include_usage: true }, // so the stream reports its token counts to compare with
    });

    const response = await new GatewayClient(customer.apiKey).streamChatCompletion(question, {
      headers: { 'x-request-id': requestId },
    });
    const streamedUsage = parseChatCompletionStream(response.data).chunks.at(-1)?.usage;
    const events = await usageEvents.waitForEventsOfRequest(requestId);

    expect(response.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      org_id: customer.orgId,
      model: question.model,
      prompt_tokens: streamedUsage?.prompt_tokens,
      completion_tokens: streamedUsage?.completion_tokens,
      total_tokens: streamedUsage?.total_tokens,
      stream: true,
    });
  });

  // Billing skips an event whose event_id it has already seen (R5.5), so a reused event_id would mean
  // real usage that is never billed. Different max_tokens give each question different token counts,
  // so an event matched to the wrong question shows up.
  it('publishes a separate event with its own token counts and a unique event_id for each of 5 questions sent at the same time (R5.1)', async () => {
    const gateway = new GatewayClient(customer.apiKey);
    const questions = [1, 2, 3, 4, 5].map((maxTokens) => ({
      requestId: DataFactory.requestId(),
      question: DataFactory.chatCompletion({ max_tokens: maxTokens }),
    }));

    const responses = await Promise.all(
      questions.map(({ requestId, question }) =>
        gateway.createChatCompletion(question, { headers: { 'x-request-id': requestId } }),
      ),
    );
    const eventsPerQuestion = await Promise.all(
      questions.map(({ requestId }) => usageEvents.waitForEventsOfRequest(requestId)),
    );

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    expect(eventsPerQuestion.map((events) => events.length)).toEqual([1, 1, 1, 1, 1]);
    expect(eventsPerQuestion.map((events) => events[0].completion_tokens)).toEqual(
      responses.map((response) => response.data.usage.completion_tokens),
    );
    const eventIds = eventsPerQuestion.map((events) => events[0].event_id);
    expect(new Set(eventIds).size).toBe(5);
  });
});
