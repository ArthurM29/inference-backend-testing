import { beforeAll, describe, expect, it } from 'vitest';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { waitUntilFound } from '../../../framework/helpers/clock.js';
import { sharedUsageEventPublisher, type UsageEventPublisher } from '../../../framework/helpers/UsageEventPublisher.js';
import { PostgresUsageRepository } from '../../../framework/repositories/PostgresUsageRepository.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';

// billing-service has no API for billing: its entry point is the RabbitMQ queue. These tests publish
// usage events themselves, playing the gateway, and check what billing saves in Postgres.
describe('billing-service: usage events from RabbitMQ', () => {
  let customer: Customer;
  let usageEvents: UsageEventPublisher;
  const postgresUsage = new PostgresUsageRepository();

  beforeAll(async () => {
    customer = await new AdminService().createCustomer(); // usage records must belong to a real organization
    usageEvents = await sharedUsageEventPublisher();
  });

  it('saves one usage record per event, with the cost rounded up to a whole micro-USD (R5.1, R5.3)', async () => {
    const fbSmallPricePerThousandTokens = 200; // micro-USD, from R5.3
    const publishedEvent = DataFactory.usageEvent({
      org_id: customer.orgId,
      credential_id: customer.apiKeyId,
      model: 'fb-small',
      prompt_tokens: 7,
      completion_tokens: 6,
      total_tokens: 13, // chosen so the cost has a fraction: 2.6
    });
    const expectedCost = Math.ceil((publishedEvent.total_tokens * fbSmallPricePerThousandTokens) / 1000); // rounded up (R5.3)

    await usageEvents.publish(publishedEvent);
    const records = await waitUntilFound('usage record', async () => {
      const found = await postgresUsage.findUsageRecordsByEventId(publishedEvent.event_id);
      return found.length > 0 ? found : null;
    });

    expect(records).toEqual([
      {
        event_id: publishedEvent.event_id,
        request_id: publishedEvent.request_id,
        org_id: customer.orgId,
        credential_type: 'api_key',
        credential_id: customer.apiKeyId,
        model: 'fb-small',
        prompt_tokens: 7,
        completion_tokens: 6,
        total_tokens: 13,
        cost_micro_usd: expectedCost,
        stream: false,
        created_at: new Date(publishedEvent.created_at),
      },
    ]);
  });
});
