-- Fixed seed data. Idempotent: safe to run many times.
insert into orgs (id, name, rate_limit_per_min) values
  ('11111111-1111-1111-1111-111111111111', 'acme', 60),
  ('22222222-2222-2222-2222-222222222222', 'globex', 20)
on conflict do nothing;

insert into models (id, price_per_1k_tokens_micro_usd, max_output_tokens) values
  ('fb-small', 200, 256),
  ('fb-large', 1500, 512)
on conflict do nothing;

-- Plaintext keys: sk-lab-acme-0000000000000000000001, sk-lab-globex-00000000000000000002
insert into api_keys (id, org_id, name, prefix, key_hash) values
  ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'acme default',
   left('sk-lab-acme-0000000000000000000001', 12), encode(sha256(convert_to('sk-lab-acme-0000000000000000000001', 'UTF8')), 'hex')),
  ('b0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'globex default',
   left('sk-lab-globex-00000000000000000002', 12), encode(sha256(convert_to('sk-lab-globex-00000000000000000002', 'UTF8')), 'hex'))
on conflict do nothing;

insert into oauth_clients (client_id, org_id, secret_hash, scopes) values
  ('acme-service', '11111111-1111-1111-1111-111111111111',
   encode(sha256(convert_to('acme-secret', 'UTF8')), 'hex'), '{inference:invoke,usage:read}'),
  ('globex-readonly', '22222222-2222-2222-2222-222222222222',
   encode(sha256(convert_to('globex-secret', 'UTF8')), 'hex'), '{usage:read}')
on conflict do nothing;
