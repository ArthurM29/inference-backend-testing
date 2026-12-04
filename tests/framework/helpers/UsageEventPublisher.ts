import amqp, { type Channel, type ChannelModel } from 'amqplib';
import type { UsageEvent } from './UsageEventListener.js';

const BILLING_QUEUE = 'usage.events';

// Sends usage events straight into billing-service's own queue, so billing can be tested on its own.
// Not through the `usage` exchange the gateway publishes to: that exchange copies every message to every
// listener bound to it, including other test files' (e.g. the gateway's usage event tests), and test files
// must not see each other's messages. The exchange → billing link is covered by the reconciliation test.
// Message settings as the gateway's, from BUILD_SPEC.md ("Usage event"): persistent, JSON, message id = event_id.
export class UsageEventPublisher {
  private constructor(
    private readonly connection: ChannelModel,
    private readonly channel: Channel,
  ) {}

  static async start(): Promise<UsageEventPublisher> {
    const connection = await amqp.connect(process.env.RABBIT_URL ?? 'amqp://lab:lab@localhost:5672');
    const channel = await connection.createChannel();
    return new UsageEventPublisher(connection, channel);
  }

  async sendToBillingQueue(event: UsageEvent): Promise<void> {
    this.channel.sendToQueue(BILLING_QUEUE, Buffer.from(JSON.stringify(event)), {
      persistent: true,
      contentType: 'application/json',
      messageId: event.event_id,
    });
  }

  // Sends any text as a usage event message, for testing how billing handles broken events.
  // `messageId` labels the message, so a test can find it again, e.g. in the dead-letter queue.
  async sendRawMessageToBillingQueue(content: string, messageId: string): Promise<void> {
    this.channel.sendToQueue(BILLING_QUEUE, Buffer.from(content), {
      persistent: true,
      contentType: 'application/json',
      messageId,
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
