import { describe, expect, it } from 'vitest';
import { AdminClient } from '../../../framework/clients/AdminClient.js';
import { PostgresApiKeyRepository } from '../../../framework/repositories/PostgresApiKeyRepository.js';
import { RedisApiKeyCacheRepository } from '../../../framework/repositories/RedisApiKeyCacheRepository.js';
import { AdminService } from '../../../framework/services/AdminService.js';

describe('admin-api: POST /admin/api-keys/:keyId/revoke', () => {
  // The gateway keeps a copy of each used API key in Redis for 60 s. Revoking must delete that copy,
  // otherwise the revoked key keeps working from it (R7.1). The test writes the copy itself, as the
  // gateway would, so it needs only admin-api. Source of the cache format: BUILD_SPEC.md.
  it('records the revocation in Postgres and deletes the cached copy of the API key in Redis (R7.1)', async () => {
    const customer = await new AdminService().createCustomer();
    const postgresApiKeys = new PostgresApiKeyRepository();
    const redisApiKeyCache = new RedisApiKeyCacheRepository();
    await redisApiKeyCache.cacheApiKey(customer.apiKey, { id: customer.apiKeyId, org_id: customer.orgId, revoked: false });

    const response = await new AdminClient().revokeApiKey(customer.apiKeyId);
    const revokedAtInPostgres = await postgresApiKeys.findRevokedAt(customer.apiKeyId);
    const cachedAfterRevoking = await redisApiKeyCache.findByApiKey(customer.apiKey);

    expect(response.status).toBe(200);
    expect(response.data).toMatchObject({ id: customer.apiKeyId, revoked_at: expect.any(String) });
    expect(revokedAtInPostgres?.toISOString()).toBe(response.data.revoked_at); // the time the API reports is the one stored
    expect(cachedAfterRevoking).toBeNull();
  });
});
