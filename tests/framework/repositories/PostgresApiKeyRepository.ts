import { createHash } from 'node:crypto';
import { sharedDb, type DbHelper } from '../helpers/DbHelper.js';

// The api_keys table in Postgres: the source of truth for API keys.
export class PostgresApiKeyRepository {
  constructor(private readonly db: DbHelper = sharedDb()) {}

  // Stores the key the way admin-api does (BUILD_SPEC.md section 7): only its SHA-256 hash and its first
  // 12 characters, never the key itself.
  async insertApiKey(id: string, organizationId: string, name: string, apiKey: string): Promise<void> {
    const keyHash = createHash('sha256').update(apiKey).digest('hex');
    await this.db.query('insert into api_keys (id, org_id, name, prefix, key_hash) values ($1, $2, $3, $4, $5)', [
      id, organizationId, name, apiKey.slice(0, 12), keyHash,
    ]);
  }

  // Revokes the key in Postgres only, without going through admin-api, so the gateway's cached copy
  // in Redis is left alone. For cache tests: the two storages then disagree.
  async markRevoked(apiKeyId: string): Promise<void> {
    await this.db.query('update api_keys set revoked_at = now() where id = $1', [apiKeyId]);
  }

  // When the key was revoked, or null if it is active.
  async findRevokedAt(apiKeyId: string): Promise<Date | null> {
    const rows = await this.db.query<{ revoked_at: Date | null }>('select revoked_at from api_keys where id = $1', [apiKeyId]);
    return rows[0].revoked_at;
  }
}
