import amqp, { type Channel, type ChannelModel } from 'amqplib';
import type { UsageEvent } from './UsageEventListener.js';

const USAGE_EXCHANGE = 'usage';
const USAGE_ROUTING_KEY = 'usage.recorded';

// Publishes usage events to RabbitMQ the way the gateway does, so billing-service can be tested on its own.
// Settings from BUILD_SPEC.md ("Usage event"): exchange `usage`, routing key `usage.recorded`,
// persistent, JSON, message id = event_id.
export class UsageEventPublisher {
  private constructor(
    private readonly connection: ChannelModel,
    private readonly channel: Channel,
  ) {}

  static async start(): Promise<UsageEventPublisher> {
    const connection = await amqp.connect(process.env.RABBIT_URL ?? 'amqp://lab:lab@localhost:5672');
    const channel = await connection.createChannel();
    await channel.assertExchange(USAGE_EXCHANGE, 'topic', { durable: true });
    return new UsageEventPublisher(connection, channel);
  }

  async publish(event: UsageEvent): Promise<void> {
    this.channel.publish(USAGE_EXCHANGE, USAGE_ROUTING_KEY, Buffer.from(JSON.stringify(event)), {
      persistent: true,
      contentType: 'application/json',
      messageId: event.event_id,
    });
  }

  async stop(): Promise<void> {
    await this.channel.close();
    await this.connection.close();
  }
}

let shared: Promise<UsageEventPublisher> | null = null;

// One publisher per test file, stopped by tests/framework/setup.ts.
export function sharedUsageEventPublisher(): Promise<UsageEventPublisher> {
  shared ??= UsageEventPublisher.start();
  return shared;
}

export async function stopSharedUsageEventPublisher(): Promise<void> {
  if (!shared) return;
  const publisher = await shared;
  shared = null;
  await publisher.stop();
}
