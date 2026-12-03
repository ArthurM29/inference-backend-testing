import { beforeAll, describe, expect, it } from 'vitest';
import { expectNoUsageEventForRejectedRequest } from '../../../framework/assertions/expectNoUsageEventForRejectedRequest.js';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { waitIfMinuteEndsWithin } from '../../../framework/helpers/clock.js';
import { parseChatCompletionStream } from '../../../framework/helpers/serverSentEvents.js';
import { sharedUsageEventListener, type UsageEventListener } from '../../../framework/helpers/UsageEventListener.js';
import { expectToMatchSchema } from '../../../framework/schemas/expectToMatchSchema.js';
import { UsageEventSchema } from '../../../framework/schemas/UsageEventSchema.js';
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

  describe('answered questions', () => {
    it('publishes the usage event in the agreed format (R5.1)', async () => {
      const requestId = DataFactory.requestId();

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': requestId },
      });
      const events = await usageEvents.waitForEventsOfRequest(requestId);

      expect(response.status).toBe(200);
      expect(events).toHaveLength(1);
      expectToMatchSchema(UsageEventSchema, events[0]);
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
        credential_id: customer.apiKeyId,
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

    // One customer must never be billed for another's usage. Sent at the same moment, so a mix-up
    // between requests handled together would show. Different max_tokens give the answers different
    // token counts, so an amount moved to the other customer's event shows too.
    it('publishes each event with the organization and token counts of the customer who asked, when two customers ask at the same time (R5.1)', async () => {
      const [firstCustomer, secondCustomer] = await Promise.all([
        new AdminService().createCustomer(),
        new AdminService().createCustomer(),
      ]);
      const firstRequestId = DataFactory.requestId();
      const secondRequestId = DataFactory.requestId();

      const responses = await Promise.all([
        new GatewayClient(firstCustomer.apiKey).createChatCompletion(DataFactory.chatCompletion({ max_tokens: 3 }), {
          headers: { 'x-request-id': firstRequestId },
        }),
        new GatewayClient(secondCustomer.apiKey).createChatCompletion(DataFactory.chatCompletion({ max_tokens: 7 }), {
          headers: { 'x-request-id': secondRequestId },
        }),
      ]);
      const [firstEvents, secondEvents] = await Promise.all([
        usageEvents.waitForEventsOfRequest(firstRequestId),
        usageEvents.waitForEventsOfRequest(secondRequestId),
      ]);

      const [firstResponse, secondResponse] = responses;
      expect([firstResponse.status, secondResponse.status]).toEqual([200, 200]);
      expect(firstEvents).toHaveLength(1);
      expect(firstEvents[0]).toMatchObject({
        org_id: firstCustomer.orgId,
        prompt_tokens: firstResponse.data.usage.prompt_tokens,
        completion_tokens: firstResponse.data.usage.completion_tokens, // 3
        total_tokens: firstResponse.data.usage.total_tokens,
      });
      expect(secondEvents).toHaveLength(1);
      expect(secondEvents[0]).toMatchObject({
        org_id: secondCustomer.orgId,
        prompt_tokens: secondResponse.data.usage.prompt_tokens,
        completion_tokens: secondResponse.data.usage.completion_tokens, // 7
        total_tokens: secondResponse.data.usage.total_tokens,
      });
    });
  });

  // A rejected question must not be billed. expectNoUsageEventForRejectedRequest explains how "no event" is proven.
  describe('rejected questions', () => {

    it('publishes no usage event when the API key is unknown (401)', async () => {
      const requestId = DataFactory.requestId();

      const response = await new GatewayClient(DataFactory.unknownApiKey()).createChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': requestId },
      });

      expect(response.status).toBe(401);
      await expectNoUsageEventForRejectedRequest(requestId, { usageEvents, markerCustomer: customer });
    });

    it.each([
      { condition: 'messages is an empty list', question: DataFactory.chatCompletion({ messages: [] }), status: 400 },
      { condition: 'the model does not exist', question: DataFactory.chatCompletion({ model: 'fb-unknown' }), status: 404 },
    ])('publishes no usage event when $condition ($status)', async ({ question, status }) => {
      const requestId = DataFactory.requestId();

      const response = await new GatewayClient(customer.apiKey).createChatCompletion(question, {
        headers: { 'x-request-id': requestId },
      });

      expect(response.status).toBe(status);
      await expectNoUsageEventForRejectedRequest(requestId, { usageEvents, markerCustomer: customer });
    });

    it('publishes no usage event when the question is over the rate limit (429) (R4.4)', { timeout: 20_000 }, async () => {
      const lowLimitCustomer = await new AdminService().createCustomer({ requestsPerMinute: 1 });
      const gateway = new GatewayClient(lowLimitCustomer.apiKey);
      const requestId = DataFactory.requestId();
      await waitIfMinuteEndsWithin(10); // both questions in the same minute
      expect((await gateway.createChatCompletion(DataFactory.chatCompletion())).status).toBe(200); // uses up the limit

      const response = await gateway.createChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': requestId },
      });

      expect(response.status).toBe(429);
      await expectNoUsageEventForRejectedRequest(requestId, { usageEvents, markerCustomer: customer });
    });
  });
});
