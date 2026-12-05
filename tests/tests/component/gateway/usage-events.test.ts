import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectNoUsageEventForRejectedRequest } from '../../../framework/assertions/expectNoUsageEventForRejectedRequest.js';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { waitIfMinuteEndsWithin } from '../../../framework/helpers/clock.js';
import { InProcessGateway } from '../../../framework/helpers/InProcessGateway.js';
import { sharedUsageEventListener, type UsageEventListener } from '../../../framework/helpers/UsageEventListener.js';
import { expectToMatchSchema } from '../../../framework/schemas/expectToMatchSchema.js';
import { UsageEventSchema } from '../../../framework/schemas/UsageEventSchema.js';
import type { Customer } from '../../../framework/services/AdminService.js';
import { PostgresCustomerService } from '../../../framework/services/PostgresCustomerService.js';
import { StubInferenceEngine } from '../../../framework/stubs/StubInferenceEngine.js';

// After answering, the gateway publishes a usage event to RabbitMQ; billing-service turns it into the bill.
// These tests read a copy of the events, so they check what the gateway sends, not what billing does with it.
describe('gateway: usage events published to RabbitMQ', () => {
  const inferenceEngine = new StubInferenceEngine();
  let gatewayUnderTest: InProcessGateway;
  let customer: Customer;
  let usageEvents: UsageEventListener;

  beforeAll(async () => {
    gatewayUnderTest = await InProcessGateway.start({ inferenceEngineUrl: inferenceEngine.url });
    customer = await new PostgresCustomerService().createCustomer();
    usageEvents = await sharedUsageEventListener(); // listening before any question is sent
  });

  beforeEach(() => {
    inferenceEngine.answers(); // an ordinary answer: "one two", 6 + 2 tokens
  });

  afterAll(async () => {
    inferenceEngine.reset();
    await gatewayUnderTest.stop();
  });

  describe('answered questions', () => {
    it('publishes the usage event in the agreed format (R5.1)', async () => {
      const requestId = DataFactory.requestId();

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).createChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': requestId },
      });
      const events = await usageEvents.waitForEventsOfRequest(requestId);

      expect(response.status).toBe(200);
      expect(events).toHaveLength(1);
      expectToMatchSchema(UsageEventSchema, events[0]);
    });

    it('publishes one usage event per answer, with the customer, the model and the token counts of the answer (R5.1)', async () => {
      inferenceEngine.answers({ promptTokens: 7, completionTokens: 6 });
      const requestId = DataFactory.requestId(); // to find this question's event among all others

      const question = DataFactory.chatCompletion({ model: 'fb-large' }); // not the default, so a stuck default model fails

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).createChatCompletion(question, {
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
        prompt_tokens: 7,
        completion_tokens: 6,
        total_tokens: 7 + 6,
        stream: false,
      });
    });

    it('publishes one usage event for a streamed answer, with the token counts the model reported at the end of the stream (R5.1, R5.8)', async () => {
      inferenceEngine.answers({ text: 'one two three four', promptTokens: 7, completionTokens: 4 });
      const requestId = DataFactory.requestId();
      const question = DataFactory.chatCompletion({ model: 'fb-large' });

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).streamChatCompletion(question, {
        headers: { 'x-request-id': requestId },
      });
      const events = await usageEvents.waitForEventsOfRequest(requestId);

      expect(response.status).toBe(200);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        org_id: customer.orgId,
        model: question.model,
        prompt_tokens: 7,
        completion_tokens: 4,
        total_tokens: 7 + 4,
        stream: true,
      });
    });

    // Billing skips an event whose event_id it has already seen (R5.5), so a reused event_id would mean
    // real usage that is never billed. The model answers each question with as many tokens as its
    // max_tokens, so an event matched to the wrong question shows up.
    it('publishes a separate event with its own token counts and a unique event_id for each of 5 questions sent at the same time (R5.1)', async () => {
      inferenceEngine.answers((request) => ({ completionTokens: request.max_tokens }));
      const gateway = new GatewayClient(customer.apiKey, gatewayUnderTest.url);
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
      expect(eventsPerQuestion.map((events) => events[0].completion_tokens)).toEqual([1, 2, 3, 4, 5]);
      const eventIds = eventsPerQuestion.map((events) => events[0].event_id);
      expect(new Set(eventIds).size).toBe(5);
    });

    // One customer must never be billed for another's usage. Sent at the same moment, so a mix-up
    // between requests handled together would show. The model answers each question with as many tokens
    // as its max_tokens, so an amount moved to the other customer's event shows too.
    it('publishes each event with the organization and token counts of the customer who asked, when two customers ask at the same time (R5.1)', async () => {
      inferenceEngine.answers((request) => ({ completionTokens: request.max_tokens }));
      const [firstCustomer, secondCustomer] = await Promise.all([
        new PostgresCustomerService().createCustomer(),
        new PostgresCustomerService().createCustomer(),
      ]);
      const firstRequestId = DataFactory.requestId();
      const secondRequestId = DataFactory.requestId();

      const responses = await Promise.all([
        new GatewayClient(firstCustomer.apiKey, gatewayUnderTest.url).createChatCompletion(DataFactory.chatCompletion({ max_tokens: 3 }), {
          headers: { 'x-request-id': firstRequestId },
        }),
        new GatewayClient(secondCustomer.apiKey, gatewayUnderTest.url).createChatCompletion(DataFactory.chatCompletion({ max_tokens: 7 }), {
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
        completion_tokens: 3,
      });
      expect(secondEvents).toHaveLength(1);
      expect(secondEvents[0]).toMatchObject({
        org_id: secondCustomer.orgId,
        completion_tokens: 7,
      });
    });
  });

  // A rejected question must not be billed. expectNoUsageEventForRejectedRequest explains how "no event" is proven.
  describe('rejected questions', () => {

    it('publishes no usage event when the API key is unknown (401)', async () => {
      const requestId = DataFactory.requestId();

      const response = await new GatewayClient(DataFactory.unknownApiKey(), gatewayUnderTest.url).createChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': requestId },
      });

      expect(response.status).toBe(401);
      await expectNoUsageEventForRejectedRequest(requestId, { usageEvents, markerCustomer: customer, gatewayUrl: gatewayUnderTest.url });
    });

    it.each([
      { condition: 'messages is an empty list', question: DataFactory.chatCompletion({ messages: [] }), status: 400 },
      { condition: 'the model does not exist', question: DataFactory.chatCompletion({ model: 'fb-unknown' }), status: 404 },
    ])('publishes no usage event when $condition ($status)', async ({ question, status }) => {
      const requestId = DataFactory.requestId();

      const response = await new GatewayClient(customer.apiKey, gatewayUnderTest.url).createChatCompletion(question, {
        headers: { 'x-request-id': requestId },
      });

      expect(response.status).toBe(status);
      await expectNoUsageEventForRejectedRequest(requestId, { usageEvents, markerCustomer: customer, gatewayUrl: gatewayUnderTest.url });
    });

    it('publishes no usage event when the question is over the rate limit (429) (R4.4)', { timeout: 20_000 }, async () => {
      const lowLimitCustomer = await new PostgresCustomerService().createCustomer({ requestsPerMinute: 1 });
      const gateway = new GatewayClient(lowLimitCustomer.apiKey, gatewayUnderTest.url);
      const requestId = DataFactory.requestId();
      await waitIfMinuteEndsWithin(10); // both questions in the same minute
      expect((await gateway.createChatCompletion(DataFactory.chatCompletion())).status).toBe(200); // uses up the limit

      const response = await gateway.createChatCompletion(DataFactory.chatCompletion(), {
        headers: { 'x-request-id': requestId },
      });

      expect(response.status).toBe(429);
      await expectNoUsageEventForRejectedRequest(requestId, { usageEvents, markerCustomer: customer, gatewayUrl: gatewayUnderTest.url });
    });
  });
});
