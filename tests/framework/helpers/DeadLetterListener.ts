import amqp, { type Channel, type ChannelModel } from 'amqplib';
import { sleep } from './clock.js';

// A message billing-service set aside because it could not process it (R5.10).
export interface DeadLetteredMessage {
  messageId: string | undefined;
  content: string;
  // Headers billing adds when it sets a message aside.
  errorReason: string | undefined;
  errorService: string | undefined;
  originalQueue: string | undefined;
}

const DEAD_LETTER_EXCHANGE = 'usage.dlx';

// Receives a copy of every message billing-service sets aside, without taking them from the
// dead-letter queue (usage.dead). Works like UsageEventListener: billing publishes the message to the
// `usage.dlx` exchange, which copies it to every queue bound to it, including this listener's temporary
// one. Start it before publishing.
export class DeadLetterListener {
  private readonly received: DeadLetteredMessage[] = [];

  private constructor(
    private readonly connection: ChannelModel,
    private readonly channel: Channel,
  ) {}

  static async start(): Promise<DeadLetterListener> {
    const connection = await amqp.connect(process.env.RABBIT_URL ?? 'amqp://lab:lab@localhost:5672');
    const channel = await connection.createChannel();
    await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'fanout', { durable: true });
    const { queue } = await channel.assertQueue('', { exclusive: true });
    await channel.bindQueue(queue, DEAD_LETTER_EXCHANGE, '');

    const listener = new DeadLetterListener(connection, channel);
    await channel.consume(queue, (message) => {
      if (!message) return;
      const headers = message.properties.headers ?? {};
      listener.received.push({
        messageId: message.properties.messageId,
        content: message.content.toString(),
        errorReason: headers['x-error-reason'],
        errorService: headers['x-error-service'],
        originalQueue: headers['x-original-queue'],
      });
    }, { noAck: true });
    return listener;
  }

  // Waits for the dead-lettered copy of one message, found by its message id.
  async waitForMessage(messageId: string, { timeoutMs = 5000 } = {}): Promise<DeadLetteredMessage> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.received.find((message) => message.messageId === messageId);
      if (found) return found;
      await sleep(50);
    }
    throw new Error(`message ${messageId} was not dead-lettered within ${timeoutMs} ms`);
  }

  async stop(): Promise<void> {
    await this.channel.close();
    await this.connection.close();
  }
}

let shared: Promise<DeadLetterListener> | null = null;

// One listener per test file, stopped by tests/framework/setup.ts.
export function sharedDeadLetterListener(): Promise<DeadLetterListener> {
  shared ??= DeadLetterListener.start();
  return shared;
}

export async function stopSharedDeadLetterListener(): Promise<void> {
  if (!shared) return;
  const listener = await shared;
  shared = null;
  await listener.stop();
}
