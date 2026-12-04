// Consumes usage events → usage_records + daily_usage, exactly once per event_id.
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { z } from 'zod';
import {
  createServer, start, createPool, withTx, readiness, envInt, connectRabbit, costMicroUsd,
  USAGE_EXCHANGE, USAGE_ROUTING_KEY, USAGE_QUEUE, DLX_EXCHANGE, DEAD_QUEUE, type RabbitConnection,
} from '@lab/common';

const PORT = envInt('PORT', 8083);
const CONSUMER_DELAY_MS = envInt('CONSUMER_DELAY_MS', 0);
const MAX_ATTEMPTS = 3;

const UsageEvent = z.object({
  event_id: z.string().uuid(),
  request_id: z.string().min(1),
  org_id: z.string().uuid(),
  credential_type: z.enum(['api_key', 'oauth']),
  credential_id: z.string().min(1),
  model: z.string().min(1),
  prompt_tokens: z.number().int().min(0),
  completion_tokens: z.number().int().min(0),
  total_tokens: z.number().int().min(0),
  stream: z.boolean(),
  created_at: z.string().datetime({ offset: true }),
});
type UsageEvent = z.infer<typeof UsageEvent>;

class InvalidMessage extends Error {}

const stats = { processed: 0, duplicates_skipped: 0, dead_lettered: 0, retries: 0 };
const attempts = new Map<string, number>();

const pool = createPool();
const app = createServer('billing-service');
const log = app.log;

let conn: RabbitConnection | null = null;
let channel: ConfirmChannel | null = null;
let consumerTag: string | null = null;
let inFlight = 0;

function parse(msg: ConsumeMessage): UsageEvent {
  let json: unknown;
  try {
    json = JSON.parse(msg.content.toString('utf8'));
  } catch {
    throw new InvalidMessage('body is not valid JSON');
  }
  const r = UsageEvent.safeParse(json);
  if (!r.success) throw new InvalidMessage(`schema: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  return r.data;
}

// Returns true if a new record was written, false if it was a duplicate.
async function record(ev: UsageEvent): Promise<boolean> {
  return withTx(pool, async (c) => {
    const m = await c.query<{ price: string }>('select price_per_1k_tokens_micro_usd as price from models where id = $1', [ev.model]);
    if (!m.rows[0]) throw new InvalidMessage(`unknown model ${ev.model}`);
    const cost = costMicroUsd(ev.total_tokens, m.rows[0].price).toString();

    const inserted = await c.query(
      `insert into usage_records (event_id, request_id, org_id, credential_type, credential_id, model,
         prompt_tokens, completion_tokens, total_tokens, cost_micro_usd, stream, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (event_id) do nothing returning id`,
      [ev.event_id, ev.request_id, ev.org_id, ev.credential_type, ev.credential_id, ev.model,
        ev.prompt_tokens, ev.completion_tokens, ev.total_tokens, cost, ev.stream, ev.created_at],
    );
    if (inserted.rowCount === 0) return false;

    await c.query(
      `insert into daily_usage (org_id, day, model, request_count, total_tokens, cost_micro_usd)
       values ($1, ($2::timestamptz at time zone 'UTC')::date, $3, 1, $4, $5)
       on conflict (org_id, day, model) do update set
         request_count = daily_usage.request_count + 1,
         total_tokens = daily_usage.total_tokens + excluded.total_tokens,
         cost_micro_usd = daily_usage.cost_micro_usd + excluded.cost_micro_usd`,
      [ev.org_id, ev.created_at, ev.model, ev.total_tokens, cost],
    );
    return true;
  });
}

// Sets a message aside in the dead-letter queue with the reason attached as headers, so whoever inspects
// usage.dead sees why without searching the logs. Publishes the copy first and acks the original only once
// RabbitMQ has confirmed the copy; if that fails, rejects it, so RabbitMQ dead-letters it without a reason.
async function deadLetter(ch: ConfirmChannel, msg: ConsumeMessage, reason: string) {
  try {
    ch.publish(DLX_EXCHANGE, '', msg.content, {
      persistent: true,
      contentType: msg.properties.contentType,
      messageId: msg.properties.messageId,
      headers: {
        ...msg.properties.headers,
        'x-error-reason': reason,
        'x-error-service': 'billing-service',
        'x-failed-at': new Date().toISOString(),
        'x-original-queue': USAGE_QUEUE,
      },
    });
    await ch.waitForConfirms();
    ch.ack(msg);
  } catch (err) {
    log.error({ message_id: msg.properties.messageId, err: (err as Error).message }, 'could not publish to dead-letter queue; rejecting instead');
    ch.nack(msg, false, false);
  }
}

async function handle(ch: ConfirmChannel, msg: ConsumeMessage) {
  inFlight++;
  const key = msg.properties.messageId ?? `tag:${msg.fields.deliveryTag}`;
  try {
    if (CONSUMER_DELAY_MS > 0) await new Promise((r) => setTimeout(r, CONSUMER_DELAY_MS));
    const ev = parse(msg);
    const msgLog = log.child({ request_id: ev.request_id, event_id: ev.event_id });
    const isNew = await record(ev);
    ch.ack(msg);
    attempts.delete(key);
    if (isNew) {
      stats.processed++;
      msgLog.info({ org_id: ev.org_id, model: ev.model, total_tokens: ev.total_tokens }, 'usage recorded');
    } else {
      stats.duplicates_skipped++;
      msgLog.info('duplicate event skipped');
    }
  } catch (err) {
    if (err instanceof InvalidMessage) {
      stats.dead_lettered++;
      log.warn({ message_id: key, reason: err.message }, 'invalid message dead-lettered');
      await deadLetter(ch, msg, err.message);
      return;
    }
    const n = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, n);
    if (n >= MAX_ATTEMPTS) {
      attempts.delete(key);
      stats.dead_lettered++;
      log.error({ message_id: key, attempt: n, err: (err as Error).message }, 'giving up after retries; dead-lettered');
      await deadLetter(ch, msg, `failed after ${n} attempts: ${(err as Error).message}`);
    } else {
      stats.retries++;
      log.warn({ message_id: key, attempt: n, err: (err as Error).message }, 'processing failed; requeueing');
      ch.nack(msg, false, true);
    }
  } finally {
    inFlight--;
  }
}

async function connect() {
  const c = await connectRabbit(log);
  c.on('error', (err) => log.error({ err: err.message }, 'rabbitmq connection error'));
  c.on('close', () => {
    channel = null;
    conn = null;
    if (!shuttingDown) {
      log.warn('rabbitmq connection closed; reconnecting in 2s');
      setTimeout(() => connect().catch((err) => log.error({ err: err.message }, 'reconnect failed')), 2000);
    }
  });
  const ch = await c.createConfirmChannel();
  await ch.assertExchange(USAGE_EXCHANGE, 'topic', { durable: true });
  await ch.assertExchange(DLX_EXCHANGE, 'fanout', { durable: true });
  await ch.assertQueue(DEAD_QUEUE, { durable: true });
  await ch.bindQueue(DEAD_QUEUE, DLX_EXCHANGE, '');
  await ch.assertQueue(USAGE_QUEUE, { durable: true, arguments: { 'x-dead-letter-exchange': DLX_EXCHANGE } });
  await ch.bindQueue(USAGE_QUEUE, USAGE_EXCHANGE, USAGE_ROUTING_KEY);
  await ch.prefetch(10);
  const { consumerTag: tag } = await ch.consume(USAGE_QUEUE, (msg) => { if (msg) void handle(ch, msg); });
  conn = c;
  channel = ch;
  consumerTag = tag;
  log.info({ queue: USAGE_QUEUE }, 'consuming');
}

let shuttingDown = false;

app.get('/stats', async () => stats);
app.get('/ready', async (_req, reply) => {
  const r = await readiness({
    rabbitmq: async () => { if (!channel) throw new Error('not connected'); },
    postgres: () => pool.query('select 1'),
  });
  return reply.code(r.ok ? 200 : 503).send(r.body);
});

await start(app, PORT, async () => {
  shuttingDown = true;
  if (channel && consumerTag) await channel.cancel(consumerTag).catch(() => {});
  const deadline = Date.now() + 10_000;
  while (inFlight > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  await channel?.close().catch(() => {});
  await conn?.close().catch(() => {});
  await pool.end();
});
await connect();
