import { sharedDb, type DbHelper } from '../helpers/DbHelper.js';

// The api_keys table in Postgres: the source of truth for API keys.
export class PostgresApiKeyRepository {
  constructor(private readonly db: DbHelper = sharedDb()) {}

  // Revokes the key in Postgres only, without going through admin-api, so the gateway's cached copy
  // in Redis is left alone. For cache tests: the two storages then disagree.
  async markRevoked(apiKeyId: string): Promise<void> {
    await this.db.query('update api_keys set revoked_at = now() where id = $1', [apiKeyId]);
  }
}
