import { describe, expect, it } from 'vitest';
import { GatewayClient } from '../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../framework/data/DataFactory.js';
import { AdminService } from '../../framework/services/AdminService.js';
import { UsageService } from '../../framework/services/UsageService.js';

// Reconciliation: what the gateway answered must equal what billing recorded. Real metering systems
// run this comparison regularly (e.g. nightly) to catch usage lost or doubled anywhere between the
// gateway, RabbitMQ and billing. Here it runs for one fresh customer, so only its own requests count.
describe('gateway → billing-service: reconciliation', () => {
  it('bills every answered question exactly once: the billed request IDs equal the answered ones (R5.1, R5.5)', async () => {
    const customer = await new AdminService().createCustomer();
    const gateway = new GatewayClient(customer.apiKey);
    const answeredRequestIds: string[] = [];

    // Normal and streamed answers, because they publish usage in different places in the gateway.
    for (const isStreamed of [false, false, false, true, true]) {
      const requestId = DataFactory.requestId();
      const question = DataFactory.chatCompletion({ max_tokens: 3 });
      const response = isStreamed
        ? await gateway.streamChatCompletion(question, { headers: { 'x-request-id': requestId } })
        : await gateway.createChatCompletion(question, { headers: { 'x-request-id': requestId } });
      expect(response.status).toBe(200);
      answeredRequestIds.push(requestId);
    }

    const billedRequestIds = await new UsageService().waitForBilledRequestIds(customer, answeredRequestIds.length);

    expect([...billedRequestIds].sort()).toEqual([...answeredRequestIds].sort()); // order doesn't matter, only which ids
  });
});
