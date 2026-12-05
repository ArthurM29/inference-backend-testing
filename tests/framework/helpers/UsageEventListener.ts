import amqp, { type Channel, type ChannelModel } from 'amqplib';
import { sleep } from './clock.js';

// A usage event as the gateway publishes it to RabbitMQ: one per answered question,
// read by billing-service to bill the customer (R5.1).
export interface UsageEvent {
  event_id: string;
  request_id: string;
  org_id: string;
  credential_type: 'api_key' | 'oauth';
  credential_id: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  stream: boolean;
  created_at: string;
}

const USAGE_EXCHANGE = 'usage';
const USAGE_ROUTING_KEY = 'usage.recorded';

// Receives a copy of every usage event the gateway publishes, without taking them from billing-service.
//
// How: the gateway publishes to the `usage` exchange, which copies each message to every queue
// bound to it. billing-service has its own queue; this listener binds a second, temporary queue
// (deleted when the listener stops), so both get every event.
//
// Start it before sending the question: events published before the queue exists are not copied to it.
export class UsageEventListener {
  private readonly received: UsageEvent[] = [];

  private constructor(
    private readonly connection: ChannelModel,
    private readonly channel: Channel,
  ) {}

  static async start(): Promise<UsageEventListener> {
    const connection = await amqp.connect(process.env.RABBIT_URL ?? 'amqp://lab:lab@localhost:5672');
    const channel = await connection.createChannel();
    await channel.assertExchange(USAGE_EXCHANGE, 'topic', { durable: true });
    // '' lets RabbitMQ pick a unique name; exclusive: only this connection may use it, and it is deleted when we disconnect.
    const { queue } = await channel.assertQueue('', { exclusive: true });
    await channel.bindQueue(queue, USAGE_EXCHANGE, USAGE_ROUTING_KEY);

    const listener = new UsageEventListener(connection, channel);
    await channel.consume(queue, (message) => {
      if (!message) return;
      // Other tests publish broken messages on purpose (e.g. billing's dead-letter tests). They aren't
      // usage events, so they're skipped; throwing here would break this listener for the whole file.
      try {
        listener.received.push(JSON.parse(message.content.toString()) as UsageEvent);
      } catch {
        // not JSON: not a usage event
      }
    }, { noAck: true });
    return listener;
  }

  // Waits for the events of one request (matched by its x-request-id). Once the first arrives, it waits
  // `settleMs` longer, so a duplicate would be caught too. Returns [] if none arrives within `timeoutMs`.
  async waitForEventsOfRequest(requestId: string, { timeoutMs = 5000, settleMs = 500 } = {}): Promise<UsageEvent[]> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.eventsOfRequest(requestId).length > 0) {
        await sleep(settleMs);
        return this.eventsOfRequest(requestId);
      }
      await sleep(50);
    }
    return [];
  }

  // The events received so far for one request, without waiting.
  eventsOfRequest(requestId: string): UsageEvent[] {
    return this.received.filter((event) => event.request_id === requestId);
  }

  async stop(): Promise<void> {
    await this.channel.close();
    await this.connection.close();
  }
}

let shared: Promise<UsageEventListener> | null = null;

// One listener per test file, stopped by tests/framework/setup.ts, like sharedDb().
export function sharedUsageEventListener(): Promise<UsageEventListener> {
  shared ??= UsageEventListener.start();
  return shared;
}

export async function stopSharedUsageEventListener(): Promise<void> {
  if (!shared) return;
  const listener = await shared;
  shared = null;
  await listener.stop();
}
