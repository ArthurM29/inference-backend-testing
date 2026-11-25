import pg from 'pg';
import { common } from './config.js';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

export function createPool(): pg.Pool {
  return new pg.Pool({ connectionString: common.databaseUrl(), max: 10 });
}

// Run fn inside one transaction; rolls back on any error.
export async function withTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
