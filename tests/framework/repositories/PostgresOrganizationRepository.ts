import { sharedDb, type DbHelper } from '../helpers/DbHelper.js';

// The orgs table in Postgres. Organizations are normally created through admin-api; this is for tests
// that need to choose the id themselves (admin-api picks its own).
export class PostgresOrganizationRepository {
  constructor(private readonly db: DbHelper = sharedDb()) {}

  async insertOrganization(id: string, name: string): Promise<void> {
    await this.db.query('insert into orgs (id, name) values ($1, $2)', [id, name]);
  }
}
