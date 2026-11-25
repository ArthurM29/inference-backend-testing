import { Redis } from 'ioredis';
import { common } from './config.js';

export type { Redis };

export function createRedis(): Redis {
  return new Redis(common.redisUrl(), { maxRetriesPerRequest: 2, enableOfflineQueue: false });
}
