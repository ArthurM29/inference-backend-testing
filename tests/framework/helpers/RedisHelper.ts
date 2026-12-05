import { Redis } from 'ioredis';

// Direct access to the lab's Redis, for checking data the services keep there (caches, rate limit counters).
// Tests don't create this themselves: repositories use sharedRedis(), and the framework's setup file
// closes it after each test file.
export function createRedis(): Redis {
  return new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
}

// One connection per test file, created on first use.
let shared: Redis | null = null;

export function sharedRedis(): Redis {
  shared ??= createRedis();
  return shared;
}

export async function closeSharedRedis(): Promise<void> {
  await shared?.quit();
  shared = null;
}
