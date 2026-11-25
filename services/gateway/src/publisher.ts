// Publishes usage events to RabbitMQ with publisher confirms. Reconnects lazily.
import type { ConfirmChannel } from 'amqplib';
import { connectRabbit, USAGE_EXCHANGE, USAGE_ROUTING_KEY, type Logger, type RabbitConnection } from '@lab/common';

export type UsageEvent = {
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
};

export function createPublisher(log: Logger) {
  let conn: RabbitConnection | null = null;
  let channel: ConfirmChannel | null = null;
  let connecting: Promise<ConfirmChannel> | null = null;

  async function open(): Promise<ConfirmChannel> {
    const c = await connectRabbit(log, 3, 1000);
    c.on('error', (err) => log.error({ err: err.message }, 'rabbitmq connection error'));
    c.on('close', () => { conn = null; channel = null; log.warn('rabbitmq connection closed'); });
    const ch = await c.createConfirmChannel();
    ch.on('error', (err) => log.error({ err: err.message }, 'rabbitmq channel error'));
    ch.on('close', () => { channel = null; });
    await ch.assertExchange(USAGE_EXCHANGE, 'topic', { durable: true });
    conn = c;
    channel = ch;
    log.info('rabbitmq publisher ready');
    return ch;
  }

  async function getChannel(): Promise<ConfirmChannel> {
    if (channel) return channel;
    if (!connecting) connecting = open().finally(() => { connecting = null; });
    return connecting;
  }

  async function publish(event: UsageEvent): Promise<void> {
    const ch = await getChannel();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('publisher confirm timeout')), 5000);
      ch.publish(
        USAGE_EXCHANGE,
        USAGE_ROUTING_KEY,
        Buffer.from(JSON.stringify(event)),
        { persistent: true, contentType: 'application/json', messageId: event.event_id },
        (err) => {
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        },
      );
    });
  }

  return {
    publish,
    connect: () => getChannel().then(() => undefined),
    // Readiness also (re)starts a connection attempt when there is none.
    ready: () => getChannel().then(() => undefined),
    close: async () => { await conn?.close().catch(() => {}); },
  };
}
