create table private.stripe_customers (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  customer_id text not null unique,
  checkout_session_id text,
  checkout_plan_id text references public.plans(id)
);

alter table public.subscriptions add column stripe_subscription_id text unique;
