import { createRemoteJWKSet, jwtVerify, errors as joseErrors } from 'jose';
import type { Pool } from './db.js';
import type { Redis } from './redis.js';
import type { Logger } from './logger.js';
import { ApiError } from './errors.js';
import { sha256Hex } from './crypto.js';

export type Principal = {
  credentialType: 'api_key' | 'oauth';
  credentialId: string; // api_keys.id or OAuth client_id
  orgId: string;
  scopes: string[] | null; // null = API key, which has every scope
};

export const AUDIENCE = 'inference-api';
export const CLOCK_SKEW_SECONDS = 30;

type CachedKey = { id: string; org_id: string; revoked: boolean };

const unauthorized = (message: string) => new ApiError(401, 'authentication_error', message, 'invalid_api_key');

export function createAuthenticator(opts: { pool: Pool; redis: Redis; jwksUrl: string; issuer: string; apiKeyCacheTtlSeconds: number; log: Logger }) {
  const jwks = createRemoteJWKSet(new URL(opts.jwksUrl), { cooldownDuration: 30_000, timeoutDuration: 3_000 });

  async function apiKey(key: string): Promise<Principal> {
    const hash = sha256Hex(key);
    const cacheKey = `apikey:${hash}`;
    let entry: CachedKey | null = null;
    const cached = await opts.redis.get(cacheKey);
    if (cached) {
      entry = JSON.parse(cached) as CachedKey;
    } else {
      const { rows } = await opts.pool.query<{ id: string; org_id: string; revoked_at: Date | null }>(
        'select id, org_id, revoked_at from api_keys where key_hash = $1',
        [hash],
      );
      const row = rows[0];
      if (!row || row.revoked_at) throw unauthorized('Invalid or revoked API key');
      entry = { id: row.id, org_id: row.org_id, revoked: false };
      await opts.redis.set(cacheKey, JSON.stringify(entry), 'EX', opts.apiKeyCacheTtlSeconds);
    }
    if (entry.revoked) throw unauthorized('Invalid or revoked API key');

    // Don't block the request on this write.
    opts.pool
      .query('update api_keys set last_used_at = now() where id = $1', [entry.id])
      .catch((err) => opts.log.warn({ err: err.message, api_key_id: entry!.id }, 'failed to update last_used_at'));

    return { credentialType: 'api_key', credentialId: entry.id, orgId: entry.org_id, scopes: null };
  }

  async function jwt(token: string): Promise<Principal> {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        issuer: opts.issuer,
        audience: AUDIENCE,
        algorithms: ['RS256'],
        clockTolerance: CLOCK_SKEW_SECONDS,
      }));
    } catch (err) {
      if (err instanceof joseErrors.JWKSTimeout || !(err instanceof joseErrors.JOSEError)) {
        opts.log.error({ err: (err as Error).message }, 'could not verify token: JWKS unavailable');
        throw new ApiError(503, 'api_error', 'Token verification is temporarily unavailable', 'auth_unavailable');
      }
      throw unauthorized(err instanceof joseErrors.JWTExpired ? 'Token expired' : 'Invalid token');
    }
    const { jti, org_id, client_id, scope } = payload as Record<string, unknown>;
    if (typeof jti !== 'string' || typeof org_id !== 'string' || typeof client_id !== 'string') {
      throw unauthorized('Invalid token');
    }
    if (await opts.redis.exists(`revoked:jti:${jti}`)) throw unauthorized('Token revoked');
    const scopes = typeof scope === 'string' ? scope.split(' ').filter(Boolean) : [];
    return { credentialType: 'oauth', credentialId: client_id, orgId: org_id, scopes };
  }

  return async function authenticate(header: string | undefined): Promise<Principal> {
    if (!header) throw unauthorized('Missing Authorization header');
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
    if (!match) throw unauthorized('Authorization header must be "Bearer <credential>"');
    const credential = match[1];
    return credential.startsWith('sk-') ? apiKey(credential) : jwt(credential);
  };
}

export type Authenticate = ReturnType<typeof createAuthenticator>;

export function requireScope(p: Principal, scope: string): void {
  if (p.scopes !== null && !p.scopes.includes(scope)) {
    throw new ApiError(403, 'permission_error', `Credential lacks required scope "${scope}"`, 'insufficient_scope');
  }
}
