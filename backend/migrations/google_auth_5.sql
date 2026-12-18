alter table public.users add column google_subject text unique;
alter table public.users alter column password_hash drop not null;

create table private.google_oauth_attempts (
  state_hash text primary key,
  browser_hash text not null,
  code_verifier text not null,
  nonce text not null,
  next_path text not null,
  expires_at timestamptz not null default (now() + interval '10 minutes')
);

create index google_oauth_attempts_expiry_idx on private.google_oauth_attempts(expires_at);
