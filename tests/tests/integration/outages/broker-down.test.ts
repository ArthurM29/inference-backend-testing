import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AxiosResponse } from 'axios';
import { GatewayClient, type ChatCompletion } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { startService, stopService, waitUntilRabbitMqAcceptsConnections } from '../../../framework/helpers/DockerStack.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';
import { UsageService } from '../../../framework/services/UsageService.js';

// RabbitMQ (the message broker between the gateway and billing) stops for a while.
// Stops a shared service, which would break any test running alongside it. Like every test in outages/,
// it runs only on request (`npm run test:disruptive`); with `npm test` it shows as skipped.
describe.runIf(process.env.DISRUPTIVE_TESTS)('gateway and billing-service while RabbitMQ is down', () => {
  let customer: Customer;
  const outageRequestId = DataFactory.requestId();
  const questionDuringOutage = DataFactory.chatCompletion();
  let answerDuringOutage: AxiosResponse<ChatCompletion>;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();

    stopService('rabbitmq');
    answerDuringOutage = await new GatewayClient(customer.apiKey).createChatCompletion(questionDuringOutage, {
      headers: { 'x-request-id': outageRequestId },
    });
    startService('rabbitmq');
    await waitUntilRabbitMqAcceptsConnections();
  }, 120_000);

  afterAll(() => startService('rabbitmq')); // in case a step above failed while it was stopped

  it('still answers questions while RabbitMQ is down', () => {
    expect(answerDuringOutage.status).toBe(200);
  });

  // Checks the whole bill, not only that one arrived: services that just reconnected could send or
  // record wrong values.
  it('bills a new question correctly after RabbitMQ is back (R5.1)', { timeout: 60_000 }, async () => {
    const requestId = DataFactory.requestId();
    const question = DataFactory.chatCompletion();

    const response = await new GatewayClient(customer.apiKey).createChatCompletion(question, {
      headers: { 'x-request-id': requestId },
    });
    const billed = await new UsageService().waitForUsage(customer, requestId, { timeoutMs: 30_000 });

    expect(response.status).toBe(200);
    expect(billed).toMatchObject({
      model: question.model,
      promptTokens: response.data.usage.prompt_tokens,
      completionTokens: response.data.usage.completion_tokens,
      totalTokens: response.data.usage.total_tokens,
    });
  });

  // Known gap (see "Findings" in docs/test-strategy.md): when publishing fails, the gateway only logs
  // an error and never retries, so a question answered during the outage is never billed: waitForUsage
  // times out. Real systems keep such events (retry buffer or outbox) and publish them once the broker
  // is back; retries can send an event twice, hence the "exactly once" check for after the fix.
  // Remove `.fails` once fixed; Vitest reports this test as failing as soon as it passes.
  it.fails('bills a question answered while RabbitMQ was down exactly once, after RabbitMQ is back (R5.1, R5.5)', { timeout: 60_000 }, async () => {
    const usageService = new UsageService();

    const billed = await usageService.waitForUsage(customer, outageRequestId, { timeoutMs: 20_000 });
    const billedRequestIds = await usageService.waitForBilledRequestIds(customer, 1);

    expect(billed).toMatchObject({
      model: questionDuringOutage.model,
      promptTokens: answerDuringOutage.data.usage.prompt_tokens,
      completionTokens: answerDuringOutage.data.usage.completion_tokens,
      totalTokens: answerDuringOutage.data.usage.total_tokens,
    });
    expect(billedRequestIds.filter((id) => id === outageRequestId)).toHaveLength(1); // not billed twice by a retry
  });
});
