alter table public.subscriptions drop constraint subscriptions_provider_check;
alter table public.subscriptions add constraint subscriptions_provider_check
  check(provider in ('mock', 'stripe', 'stripe_promptpay', 'opn'));

alter table public.payments drop constraint payments_provider_check;
alter table public.payments add constraint payments_provider_check
  check(provider in ('mock', 'stripe', 'stripe_promptpay', 'opn'));

create table private.stripe_promptpay_orders (
  checkout_session_id text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  customer_id text not null,
  plan_id text not null references public.plans(id),
  billing_interval text not null check(billing_interval in ('month', 'year')),
  amount_satang integer not null check(amount_satang > 0),
  currency text not null check(currency = 'thb'),
  livemode boolean not null,
  status text not null default 'pending' check(status in ('pending', 'paid', 'conflict', 'expired')),
  fulfilled_at timestamptz,
  created_at timestamptz not null default now()
);

create index stripe_promptpay_orders_user_pending_idx
  on private.stripe_promptpay_orders(user_id, created_at desc) where status = 'pending';
