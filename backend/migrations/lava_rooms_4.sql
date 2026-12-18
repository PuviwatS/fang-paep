create table private.lava_rooms (
  code text primary key,
  state jsonb not null,
  expires_at timestamptz not null default (now() + interval '2 hours')
);

create index lava_rooms_expiry_idx on private.lava_rooms (expires_at);
