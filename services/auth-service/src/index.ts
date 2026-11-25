// OAuth2 client-credentials issuer: tokens, JWKS, revocation, introspection.
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { SignJWT, jwtVerify, exportJWK, calculateJwkThumbprint, errors as joseErrors } from 'jose';
import {
  createServer, start, createPool, createRedis, readiness, env, envInt, sha256Hex, safeEqualHex, AUDIENCE, CLOCK_SKEW_SECONDS,
} from '@lab/common';

const PORT = envInt('PORT', 8081);
const ISSUER = env('ISSUER', 'http://auth-service:8081');
const TOKEN_TTL = envInt('TOKEN_TTL_SECONDS', 300);

// Signing key: shared via env in k8s (so replicas agree), otherwise generated at startup.
let privateKey: KeyObject;
if (process.env.JWT_PRIVATE_KEY_PEM) {
  privateKey = createPrivateKey(process.env.JWT_PRIVATE_KEY_PEM);
} else {
  privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
}
const publicKey = createPublicKey(privateKey);
const publicJwk = await exportJWK(publicKey);
const kid = await calculateJwkThumbprint(publicJwk);
const jwks = { keys: [{ ...publicJwk, kid, alg: 'RS256', use: 'sig' }] };

const pool = createPool();
const redis = createRedis();
const app = createServer('auth-service');

// Form bodies (application/x-www-form-urlencoded) without an extra plugin.
app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
  done(null, Object.fromEntries(new URLSearchParams(body as string)));
});

type Form = Record<string, string | undefined>;

function oauthError(status: number, error: string, description: string) {
  return { status, body: { error, error_description: description } };
}

async function verifyOwnToken(token: string) {
  const { payload } = await jwtVerify(token, publicKey, {
    issuer: ISSUER, audience: AUDIENCE, algorithms: ['RS256'], clockTolerance: CLOCK_SKEW_SECONDS,
  });
  return payload;
}

app.get('/.well-known/openid-configuration', async () => ({
  issuer: ISSUER,
  token_endpoint: `${ISSUER}/oauth/token`,
  jwks_uri: `${ISSUER}/.well-known/jwks.json`,
  revocation_endpoint: `${ISSUER}/oauth/revoke`,
  introspection_endpoint: `${ISSUER}/oauth/introspect`,
  grant_types_supported: ['client_credentials'],
  token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
  id_token_signing_alg_values_supported: ['RS256'],
}));

app.get('/.well-known/jwks.json', async () => jwks);

app.post('/oauth/token', async (req, reply) => {
  reply.header('cache-control', 'no-store');
  const form = (req.body ?? {}) as Form;

  // Client credentials from HTTP Basic or from the form.
  let clientId = form.client_id;
  let clientSecret = form.client_secret;
  let usedBasic = false;
  const auth = req.headers.authorization;
  if (auth?.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    if (i > 0) {
      clientId = decodeURIComponent(decoded.slice(0, i));
      clientSecret = decodeURIComponent(decoded.slice(i + 1));
      usedBasic = true;
    }
  }

  const fail = (e: ReturnType<typeof oauthError>) => {
    if (e.status === 401 && usedBasic) reply.header('www-authenticate', 'Basic realm="auth-service"');
    return reply.code(e.status).send(e.body);
  };

  if (!form.grant_type) return fail(oauthError(400, 'invalid_request', 'grant_type is required'));
  if (form.grant_type !== 'client_credentials') {
    return fail(oauthError(400, 'unsupported_grant_type', `grant_type ${form.grant_type} is not supported`));
  }
  if (!clientId || !clientSecret) return fail(oauthError(401, 'invalid_client', 'Client authentication failed'));

  const { rows } = await pool.query<{ client_id: string; org_id: string; secret_hash: string; scopes: string[] }>(
    'select client_id, org_id, secret_hash, scopes from oauth_clients where client_id = $1',
    [clientId],
  );
  const client = rows[0];
  if (!client || !safeEqualHex(sha256Hex(clientSecret), client.secret_hash)) {
    req.log.info({ client_id: clientId }, 'client authentication failed');
    return fail(oauthError(401, 'invalid_client', 'Client authentication failed'));
  }

  let scopes = client.scopes;
  if (form.scope !== undefined) {
    const requested = form.scope.split(' ').filter(Boolean);
    const extra = requested.filter((s) => !client.scopes.includes(s));
    if (requested.length === 0 || extra.length > 0) {
      return fail(oauthError(400, 'invalid_scope', `Scope not allowed: ${extra.join(' ') || '(empty)'}`));
    }
    scopes = requested;
  }

  const scope = scopes.join(' ');
  const jti = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const accessToken = await new SignJWT({ scope, org_id: client.org_id, client_id: client.client_id })
    .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
    .setIssuer(ISSUER)
    .setSubject(client.client_id)
    .setAudience(AUDIENCE)
    .setJti(jti)
    .setIssuedAt(now)
    .setExpirationTime(now + TOKEN_TTL)
    .sign(privateKey);

  req.log.info({ client_id: client.client_id, jti, scope }, 'token issued');
  return { access_token: accessToken, token_type: 'Bearer', expires_in: TOKEN_TTL, scope };
});

app.post('/oauth/revoke', async (req, reply) => {
  const token = ((req.body ?? {}) as Form).token;
  if (!token) return reply.code(400).send({ error: 'invalid_request', error_description: 'token is required' });
  try {
    const payload = await verifyOwnToken(token);
    const ttl = Math.max(1, (payload.exp ?? 0) - Math.floor(Date.now() / 1000) + CLOCK_SKEW_SECONDS);
    await redis.set(`revoked:jti:${payload.jti}`, '1', 'EX', ttl);
    req.log.info({ jti: payload.jti }, 'token revoked');
  } catch (err) {
    if (!(err instanceof joseErrors.JOSEError)) throw err;
    // Invalid or expired tokens: nothing to revoke. RFC 7009 still answers 200.
  }
  return reply.code(200).send({});
});

app.post('/oauth/introspect', async (req) => {
  const token = ((req.body ?? {}) as Form).token;
  if (!token) return { active: false };
  try {
    const p = await verifyOwnToken(token);
    if (await redis.exists(`revoked:jti:${p.jti}`)) return { active: false };
    return { active: true, sub: p.sub, scope: p.scope, exp: p.exp, iat: p.iat, jti: p.jti, org_id: p.org_id, client_id: p.client_id };
  } catch (err) {
    if (!(err instanceof joseErrors.JOSEError)) throw err;
    return { active: false };
  }
});

app.get('/ready', async (_req, reply) => {
  const r = await readiness({ postgres: () => pool.query('select 1'), redis: () => redis.ping() });
  return reply.code(r.ok ? 200 : 503).send(r.body);
});

await start(app, PORT, async () => {
  await pool.end();
  redis.disconnect();
});
