import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { expectedCostMicroUsd, sum } from '../../../framework/data/pricing.js';
import { sharedDeadLetterListener, type DeadLetterListener } from '../../../framework/helpers/DeadLetterListener.js';
import { sharedUsageEventPublisher, type UsageEventPublisher } from '../../../framework/helpers/UsageEventPublisher.js';
import { sleep } from '../../../framework/helpers/clock.js';
import { PostgresOrganizationRepository } from '../../../framework/repositories/PostgresOrganizationRepository.js';
import { PostgresUsageRepository } from '../../../framework/repositories/PostgresUsageRepository.js';
import type { Customer } from '../../../framework/services/AdminService.js';
import { PostgresCustomerService } from '../../../framework/services/PostgresCustomerService.js';
import { BillingService } from '../../../framework/services/BillingService.js';

// billing-service has no API for billing: its entry point is the RabbitMQ queue. These tests send
// usage events straight into that queue, playing the gateway, and check what billing saves in Postgres.
describe('billing-service: usage events from RabbitMQ', () => {
  let customer: Customer;
  let usageEvents: UsageEventPublisher;
  let deadLetters: DeadLetterListener;
  const postgresUsage = new PostgresUsageRepository();

  beforeAll(async () => {
    usageEvents = await sharedUsageEventPublisher();
    deadLetters = await sharedDeadLetterListener();
  });

  beforeEach(async () => {
    customer = await new PostgresCustomerService().createCustomer();
  });

  describe('recording', () => {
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
        stream: false,
      });

      await usageEvents.sendToBillingQueue(publishedEvent);
      const records = await postgresUsage.waitForUsageRecords(publishedEvent.event_id);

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

    // A streamed answer is billed from one usage event sent after the stream ends, like any other answer.
    // Billing only saves the flag; the cost is the same.
    it('saves one usage record for a streamed answer, with every field and the usual cost (R5.1, R5.3)', async () => {
      const publishedEvent = DataFactory.usageEvent({
        org_id: customer.orgId,
        credential_id: customer.apiKeyId,
        model: 'fb-small',
        prompt_tokens: 7,
        completion_tokens: 6,
        total_tokens: 13,
        stream: true,
      });

      await usageEvents.sendToBillingQueue(publishedEvent);
      const records = await postgresUsage.waitForUsageRecords(publishedEvent.event_id);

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
          cost_micro_usd: expectedCostMicroUsd('fb-small', publishedEvent.total_tokens),
          stream: true,
          created_at: new Date(publishedEvent.created_at),
        },
      ]);
    });

    // R5.3 rounds the cost of each event, and R5.4 adds those up. The token counts are chosen so the sum of
    // the rounded costs (3 + 4 + 2 = 9) differs from rounding the summed tokens once (40 tokens: 8).
    it("adds every question to the customer's daily summary for its model: number of questions, tokens and cost (R5.3, R5.4)", async () => {
      const smallModelTokenCounts = [13, 20, 7];
      const largeModelTokenCount = 9; // unlike any fb-small count
      const smallModelEvents = smallModelTokenCounts.map((totalTokens) =>
        DataFactory.usageEvent({ org_id: customer.orgId, credential_id: customer.apiKeyId, model: 'fb-small', total_tokens: totalTokens }),
      );
      const largeModelEvent = DataFactory.usageEvent({ org_id: customer.orgId, credential_id: customer.apiKeyId, model: 'fb-large', total_tokens: largeModelTokenCount });
      const allEvents = [...smallModelEvents, largeModelEvent];
      const day = allEvents[0].created_at.slice(0, 10); // the events' UTC day

      for (const event of allEvents) await usageEvents.sendToBillingQueue(event);
      for (const event of allEvents) await postgresUsage.waitForUsageRecords(event.event_id);
      const smallModelDailySummary = await postgresUsage.findDailyUsage(customer.orgId, day, 'fb-small');
      const largeModelDailySummary = await postgresUsage.findDailyUsage(customer.orgId, day, 'fb-large');

      expect(smallModelDailySummary).toEqual({
        request_count: smallModelTokenCounts.length,
        total_tokens: sum(smallModelTokenCounts),
        cost_micro_usd: sum(smallModelTokenCounts.map((tokens) => expectedCostMicroUsd('fb-small', tokens))),
      });
      expect(largeModelDailySummary).toEqual({
        request_count: 1,
        total_tokens: largeModelTokenCount,
        cost_micro_usd: expectedCostMicroUsd('fb-large', largeModelTokenCount),
      });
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

      await usageEvents.sendToBillingQueue(publishedEvent);
      await usageEvents.sendToBillingQueue(publishedEvent); // the same event again, as a redelivery looks to billing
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

  describe('permanent errors', () => {
    // An event billing can't use must not block the queue or be retried forever: billing moves it to the
    // dead-letter queue (usage.dead), unchanged and with the reason, for someone to inspect, and goes on with the next one.
    it.each([
      { problem: 'the message is not JSON', content: () => 'not json', errorReason: 'body is not valid JSON' },
      {
        problem: 'org_id is missing',
        errorReason: 'schema: org_id Required',
        content: (customer: Customer) => {
          const { org_id: _orgId, ...eventWithoutOrganization } = DataFactory.usageEvent({ org_id: customer.orgId, credential_id: customer.apiKeyId });
          return JSON.stringify(eventWithoutOrganization);
        },
      },
      {
        problem: 'the model is unknown',
        errorReason: 'unknown model fb-unknown',
        content: (customer: Customer) =>
          JSON.stringify(DataFactory.usageEvent({ org_id: customer.orgId, credential_id: customer.apiKeyId, model: 'fb-unknown' })),
      },
    ])('moves the event to the dead-letter queue without retrying it or blocking the events after it, when $problem (R5.10)', async ({ content, errorReason }) => {
      const brokenMessageId = DataFactory.requestId();
      const brokenContent = content(customer);
      const eventAfterTheBrokenOne = DataFactory.usageEvent({ org_id: customer.orgId, credential_id: customer.apiKeyId });

      await usageEvents.sendRawMessageToBillingQueue(brokenContent, brokenMessageId);
      await usageEvents.sendToBillingQueue(eventAfterTheBrokenOne);
      const deadLettered = await deadLetters.waitForMessage(brokenMessageId);
      const recordsOfEventAfterTheBrokenOne = await postgresUsage.waitForUsageRecords(eventAfterTheBrokenOne.event_id);
    
      expect(deadLettered).toEqual({
        messageId: brokenMessageId,
        content: brokenContent,
        errorReason,
        errorService: 'billing-service',
        originalQueue: 'usage.events',
      });
      expect(recordsOfEventAfterTheBrokenOne, 'billing carries on after a broken event').toHaveLength(1);
    });
  });

  // A transient error is one that can go away, so billing retries it: 1 s, 5 s and 15 s later (R5.10).
  // Caused here with an event for an organization that doesn't exist yet: the database rejects it, and
  // billing doesn't count that as permanent. The test chooses the organization's id, so it can create it later.
  describe('transient errors', () => {
    it('records the event on a retry once the error has gone away (R5.10)', async () => {
      const organizationId = randomUUID();
      const publishedEvent = DataFactory.usageEvent({ org_id: organizationId, credential_id: customer.apiKeyId });

      const publishedAt = Date.now();
      await usageEvents.sendToBillingQueue(publishedEvent);
      await sleep(500); // the first attempt fails within milliseconds; the first retry comes after 1 s
      await new PostgresOrganizationRepository().insertOrganization(organizationId, `test-org-${organizationId}`);
      const records = await postgresUsage.waitForUsageRecords(publishedEvent.event_id, { timeoutMs: 10_000 });
      const recordedAfterMs = Date.now() - publishedAt;

      expect(records).toHaveLength(1);
      expect(recordedAfterMs, 'recorded by the first retry, not the first attempt').toBeGreaterThanOrEqual(1000);
    });

    it('moves the event to the dead-letter queue after 4 attempts when the error never goes away (R5.10)', { timeout: 40_000 }, async () => {
      const publishedEvent = DataFactory.usageEvent({ org_id: randomUUID(), credential_id: customer.apiKeyId }); // never created

      const publishedAt = Date.now();
      await usageEvents.sendToBillingQueue(publishedEvent);
      const deadLettered = await deadLetters.waitForMessage(publishedEvent.event_id, { timeoutMs: 30_000 });
      const deadLetteredAfterMs = Date.now() - publishedAt;

      expect(deadLettered).toMatchObject({
        messageId: publishedEvent.event_id,
        errorReason: 'failed after 4 attempts: insert or update on table "usage_records" violates foreign key constraint "usage_records_org_id_fkey"',
      });
      expect(deadLetteredAfterMs, 'after all three pauses: 1 s + 5 s + 15 s').toBeGreaterThanOrEqual(21_000);
    });
  });
});
