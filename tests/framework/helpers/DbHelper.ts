import pg from 'pg';

// Direct access to the lab's Postgres, for checking data behind API responses.
// Tests don't create this themselves: repositories use sharedDb(), and the
// framework's setup file closes it after each test file.
export class DbHelper {
  private readonly pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL ?? 'postgres://lab:lab@localhost:5433/inference',
    max: 2,
  });

  async query<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.pool.query<T>(sql, params);
    return result.rows;
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

// One connection pool per test file, created on first use.
let shared: DbHelper | null = null;

export function sharedDb(): DbHelper {
  shared ??= new DbHelper();
  return shared;
}

export async function closeSharedDb(): Promise<void> {
  await shared?.close();
  shared = null;
}
