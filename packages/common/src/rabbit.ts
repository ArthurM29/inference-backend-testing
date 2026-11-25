import amqp from 'amqplib';
import { common } from './config.js';
import type { Logger } from './logger.js';

export type RabbitConnection = Awaited<ReturnType<typeof amqp.connect>>;

export const USAGE_EXCHANGE = 'usage';
export const USAGE_ROUTING_KEY = 'usage.recorded';
export const USAGE_QUEUE = 'usage.events';
export const DLX_EXCHANGE = 'usage.dlx';
export const DEAD_QUEUE = 'usage.dead';

// Connect with retries, so startup order between services doesn't matter.
export async function connectRabbit(log: Logger, attempts = 30, delayMs = 2000): Promise<RabbitConnection> {
  for (let i = 1; ; i++) {
    try {
      return await amqp.connect(common.rabbitUrl());
    } catch (err) {
      if (i >= attempts) throw err;
      log.warn({ attempt: i, err: (err as Error).message }, 'rabbitmq not reachable, retrying');
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}
