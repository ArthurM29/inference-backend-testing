import { sharedDb, type DbHelper } from '../helpers/DbHelper.js';

// Reads the model catalog (the models table) for checking API responses against it.
export class PostgresModelRepository {
  constructor(private readonly db: DbHelper = sharedDb()) {}

  async listModelIds(): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>('select id from models order by id');
    return rows.map((r) => r.id);
  }
}
