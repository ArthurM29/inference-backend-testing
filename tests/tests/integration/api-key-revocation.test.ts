import { describe, expect, it } from 'vitest';
import { GatewayClient } from '../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../framework/data/DataFactory.js';
import { AdminService } from '../../framework/services/AdminService.js';

// admin-api and the gateway never call each other: when admin-api revokes a key, it deletes the
// gateway's cached copy in Redis (`apikey:<hash>`), so the gateway checks Postgres on the next question.
// Each side is right in its own component tests; this checks they agree on that shared cache entry.
// Without it, a revoked key would keep working from the cache for up to 60 s.
describe('admin-api → gateway: API key revocation', () => {
  it('rejects a revoked API key from the very next question, although it was cached (R7.1)', async () => {
    const adminService = new AdminService();
    const customer = await adminService.createCustomer();
    const gateway = new GatewayClient(customer.apiKey);
    const question = DataFactory.chatCompletion({ max_tokens: 1 });

    const answerBeforeRevoking = await gateway.createChatCompletion(question); // the gateway now has the key cached
    await adminService.revokeApiKey(customer);
    const answerAfterRevoking = await gateway.createChatCompletion(question);

    expect(answerBeforeRevoking.status).toBe(200);
    expect(answerAfterRevoking.status).toBe(401);
    expect(answerAfterRevoking.data).toEqual({
      error: { type: 'authentication_error', code: 'invalid_api_key', param: null, message: 'Invalid or revoked API key' },
    });
  });
});
