// Runs before every test file (see setupFiles in vitest.config.ts).
import { afterAll, inject } from 'vitest';
import { closeSharedDb } from './helpers/DbHelper.js';
import { stopSharedDeadLetterListener } from './helpers/DeadLetterListener.js';
import { closeSharedRedis } from './helpers/RedisHelper.js';
import { stopSharedUsageEventListener } from './helpers/UsageEventListener.js';
import { stopSharedUsageEventPublisher } from './helpers/UsageEventPublisher.js';
import './matchers.js';

// The addresses of this test group's own copy of the services (environment/globalSetup.ts). Set before the
// test file is loaded, so the clients and the in-process gateway, which read them from the environment, find them.
Object.assign(process.env, inject('testEnvironment'));

afterAll(async () => {
  await closeSharedDb();
  await closeSharedRedis();
  await stopSharedUsageEventListener();
  await stopSharedUsageEventPublisher();
  await stopSharedDeadLetterListener();
});
