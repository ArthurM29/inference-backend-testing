create table orgs (
  id uuid primary key,
  name text not null unique,
  rate_limit_per_min int not null default 60,
  created_at timestamptz not null default now()
);

create table api_keys (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  name text not null,
  prefix text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);
create index api_keys_org_id_idx on api_keys(org_id);

create table oauth_clients (
  client_id text primary key,
  org_id uuid not null references orgs(id),
  secret_hash text not null,
  scopes text[] not null
);

create table models (
  id text primary key,
  price_per_1k_tokens_micro_usd bigint not null,
  max_output_tokens int not null
);

create table usage_records (
  id bigserial primary key,
  event_id uuid not null unique,
  request_id text not null,
  org_id uuid not null references orgs(id),
  credential_type text not null check (credential_type in ('api_key','oauth')),
  credential_id text not null,
  model text not null references models(id),
  prompt_tokens int not null,
  completion_tokens int not null,
  total_tokens int not null,
  cost_micro_usd bigint not null,
  stream boolean not null,
  created_at timestamptz not null,
  recorded_at timestamptz not null default now()
);
create index usage_records_org_created_id_idx on usage_records(org_id, created_at, id);

create table daily_usage (
  org_id uuid not null references orgs(id),
  day date not null,
  model text not null references models(id),
  request_count int not null,
  total_tokens bigint not null,
  cost_micro_usd bigint not null,
  primary key (org_id, day, model)
);

create table idempotency_keys (
  key text not null,
  endpoint text not null,
  response_status int not null,
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  primary key (key, endpoint)
);
