import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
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
});
