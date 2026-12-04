import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { expectedCostMicroUsd } from '../../../framework/data/pricing.js';
import { waitUntilFound } from '../../../framework/helpers/clock.js';
import { sharedUsageEventPublisher, type UsageEventPublisher } from '../../../framework/helpers/UsageEventPublisher.js';
import { PostgresUsageRepository } from '../../../framework/repositories/PostgresUsageRepository.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';
import { BillingService } from '../../../framework/services/BillingService.js';
import { log } from 'console';

// billing-service has no API for billing: its entry point is the RabbitMQ queue. These tests publish
// usage events themselves, playing the gateway, and check what billing saves in Postgres.
describe('billing-service: usage events from RabbitMQ', () => {
  let customer: Customer;
  let usageEvents: UsageEventPublisher;
  const postgresUsage = new PostgresUsageRepository();

  beforeAll(async () => {
    usageEvents = await sharedUsageEventPublisher();
  });

  beforeEach(async () => {
    customer = await new AdminService().createCustomer();
  });

  // 13 tokens gives a fraction for both prices, so rounding up is checked for both.
  it.each([
    { model: 'fb-small' as const }, // 13 × 200 ÷ 1,000 = 2.6, rounded up to 3
    { model: 'fb-large' as const }, // 13 × 1,500 ÷ 1,000 = 19.5, rounded up to 20
  ])('saves one usage record per event, with the cost of $model rounded up to a whole micro-USD (R5.1, R5.3)', async ({ model }) => {
    const publishedEvent = DataFactory.usageEvent({
      org_id: customer.orgId,
      credential_id: customer.apiKeyId,
      model,
      prompt_tokens: 7,
      completion_tokens: 6,
      total_tokens: 13,
    });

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
        model,
        prompt_tokens: 7,
        completion_tokens: 6,
        total_tokens: 13,
        cost_micro_usd: expectedCostMicroUsd(model, publishedEvent.total_tokens),
        stream: false,
        created_at: new Date(publishedEvent.created_at),
      },
    ]);
  });

  // RabbitMQ delivers at least once: if billing saves a record but crashes before confirming it, the same
  // event arrives again. Billing must skip it by event_id, in the record and in the daily total, which it
  // updates in the same step, or the customer pays twice.
  it('records an event delivered twice only once, in the usage records and in the daily total (R5.4, R5.5)', async () => {
    const billing = new BillingService();
    const publishedEvent = DataFactory.usageEvent({
      org_id: customer.orgId,
      credential_id: customer.apiKeyId,
      model: 'fb-small',
      total_tokens: 13,
    });
    const day = publishedEvent.created_at.slice(0, 10); // the event's UTC day
    // billing has one duplicate counter for all events, from every test and customer. Only this test
    // sends duplicates, so an increase means billing has skipped ours.
    // TODO: a new test sending duplicates in parallel would make this flaky. Wait for a per-event signal
    // instead: billing's "duplicate event skipped" log line with our event_id, or (better) a per-event
    // outcome record in Postgres, to request from the developers.
    const duplicatesSkippedBefore = await billing.countDuplicatesSkipped();

    await usageEvents.publish(publishedEvent);
    await usageEvents.publish(publishedEvent); // the same event again, as a redelivery looks to billing
    await billing.waitUntilDuplicatesSkippedExceed(duplicatesSkippedBefore);
    const records = await postgresUsage.findUsageRecordsByEventId(publishedEvent.event_id);
    const dailyUsage = await postgresUsage.findDailyUsage(customer.orgId, day, 'fb-small');

    expect(records).toHaveLength(1);
    expect(dailyUsage).toEqual({
      request_count: 1,
      total_tokens: 13,
      cost_micro_usd: expectedCostMicroUsd('fb-small', publishedEvent.total_tokens),
    });
  });
});
