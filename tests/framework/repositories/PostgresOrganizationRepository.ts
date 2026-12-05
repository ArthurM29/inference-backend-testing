import { sharedDb, type DbHelper } from '../helpers/DbHelper.js';

// The orgs table in Postgres. Organizations are normally created through admin-api; this is for tests
// that must not depend on admin-api, or that need to choose the id themselves (admin-api picks its own).
export class PostgresOrganizationRepository {
  constructor(private readonly db: DbHelper = sharedDb()) {}

  // Without a rate limit, the database's default applies, as when admin-api is given none.
  async insertOrganization(id: string, name: string, rateLimitPerMinute?: number): Promise<void> {
    if (rateLimitPerMinute === undefined) {
      await this.db.query('insert into orgs (id, name) values ($1, $2)', [id, name]);
    } else {
      await this.db.query('insert into orgs (id, name, rate_limit_per_min) values ($1, $2, $3)', [id, name, rateLimitPerMinute]);
    }
  }
}
