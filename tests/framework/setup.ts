// Runs before every test file (see setupFiles in vitest.config.ts).
import { afterAll } from 'vitest';
import { closeSharedDb } from './helpers/DbHelper.js';
import { stopSharedDeadLetterListener } from './helpers/DeadLetterListener.js';
import { closeSharedRedis } from './helpers/RedisHelper.js';
import { stopSharedUsageEventListener } from './helpers/UsageEventListener.js';
import { stopSharedUsageEventPublisher } from './helpers/UsageEventPublisher.js';
import './matchers.js';

afterAll(async () => {
  await closeSharedDb();
  await closeSharedRedis();
  await stopSharedUsageEventListener();
  await stopSharedUsageEventPublisher();
  await stopSharedDeadLetterListener();
});
