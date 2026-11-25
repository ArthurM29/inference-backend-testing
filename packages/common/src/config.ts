// Read configuration from environment variables, with defaults for local runs.
export function env(name: string, def?: string): string {
  const v = process.env[name] ?? def;
  if (v === undefined || v === '') throw new Error(`Missing environment variable ${name}`);
  return v;
}

export function envInt(name: string, def: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  return n;
}

export const common = {
  databaseUrl: () => env('DATABASE_URL', 'postgres://lab:lab@localhost:5433/inference'),
  redisUrl: () => env('REDIS_URL', 'redis://localhost:6379'),
  rabbitUrl: () => env('RABBIT_URL', 'amqp://lab:lab@localhost:5672'),
  authUrl: () => env('AUTH_URL', 'http://localhost:8081'),
  issuer: () => env('ISSUER', 'http://auth-service:8081'),
  apiKeyCacheTtl: () => envInt('APIKEY_CACHE_TTL_SECONDS', 60),
};
