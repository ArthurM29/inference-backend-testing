import { expect } from 'vitest';
import { GatewayClient } from '../clients/GatewayClient.js';
import { DataFactory } from '../data/DataFactory.js';
import type { UsageEventListener } from '../helpers/UsageEventListener.js';
import type { Customer } from '../services/AdminService.js';

// Asserts that the gateway published no usage event for a rejected request (401, 400, 404, 429…),
// found by its x-request-id.
//
// "Nothing arrived" can't be proven by waiting a fixed time: a late event would be missed. Instead this
// sends a valid "marker" question and waits for its event. The gateway publishes on one channel, and
// RabbitMQ delivers a channel's messages in order, so once the marker's event has arrived, any event for
// the rejected request would have arrived before it.
//
// `markerCustomer` must be able to ask (not rate limited); its question is billed like any other.
// `gatewayUrl` must be the gateway that rejected the request: the order is only kept within one gateway's channel.
export async function expectNoUsageEventForRejectedRequest(
  rejectedRequestId: string,
  { usageEvents, markerCustomer, gatewayUrl }: { usageEvents: UsageEventListener; markerCustomer: Customer; gatewayUrl: string },
): Promise<void> {
  const markerRequestId = DataFactory.requestId();
  const marker = await new GatewayClient(markerCustomer.apiKey, gatewayUrl).createChatCompletion(DataFactory.chatCompletion({ max_tokens: 1 }), {
    headers: { 'x-request-id': markerRequestId },
  });
  expect(marker.status, `marker question: ${JSON.stringify(marker.data)}`).toBe(200);
  const markerEvents = await usageEvents.waitForEventsOfRequest(markerRequestId); // only events with the marker's request id
  expect(markerEvents, 'marker question published no usage event').toHaveLength(1);

  expect(usageEvents.eventsOfRequest(rejectedRequestId), `usage events for rejected request ${rejectedRequestId}`).toEqual([]);
}
