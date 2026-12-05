import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { sharedRedis } from '../helpers/RedisHelper.js';

// The gateway's copy of an API key in Redis, so it doesn't ask Postgres on every question.
// Format from BUILD_SPEC.md ("Authentication"): key `apikey:<sha256 of the API key>`,
// value JSON `{ id, org_id, revoked }`.
export interface CachedApiKey {
  id: string;
  org_id: string;
  revoked: boolean;
}

export interface ApiKeyCacheEntry {
  value: CachedApiKey;
  secondsUntilExpiry: number;
}

export class RedisApiKeyCacheRepository {
  constructor(private readonly redis: Redis = sharedRedis()) {}

  // The cached copy of this API key, or null when the gateway hasn't cached it (or it has expired).
  async findByApiKey(apiKey: string): Promise<ApiKeyCacheEntry | null> {
    const cacheKey = cacheKeyOf(apiKey);
    const [value, secondsUntilExpiry] = await Promise.all([this.redis.get(cacheKey), this.redis.ttl(cacheKey)]);
    if (value === null) return null;
    return { value: JSON.parse(value) as CachedApiKey, secondsUntilExpiry };
  }

  // Writes a cached copy as the gateway would, for 60 s. For admin-api tests that must not need the gateway.
  async cacheApiKey(apiKey: string, value: CachedApiKey): Promise<void> {
    await this.redis.set(cacheKeyOf(apiKey), JSON.stringify(value), 'EX', 60);
  }

  // Removes the cached copy, as if it had expired: the gateway's next question goes to Postgres.
  async deleteByApiKey(apiKey: string): Promise<void> {
    await this.redis.del(cacheKeyOf(apiKey));
  }
}

function cacheKeyOf(apiKey: string): string {
  return `apikey:${createHash('sha256').update(apiKey).digest('hex')}`;
}
