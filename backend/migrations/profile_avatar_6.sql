alter table public.profiles
  add column avatar_data bytea check (octet_length(avatar_data) <= 24000),
  add column avatar_updated_at timestamptz;

create or replace function private.account_json(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'profile', (
      select jsonb_build_object(
        'id', p.id,
        'displayName', p.display_name,
        'createdAt', p.created_at,
        'avatarUrl', case when p.avatar_data is not null then
          '/api/avatars/' || p.id || '?v=' || (extract(epoch from p.avatar_updated_at) * 1000000)::bigint
        else null end
      )
      from public.profiles p where p.id = p_user
    ),
    'subscription', (
      select jsonb_build_object(
        'planId', s.plan_id,
        'planName', pl.name,
        'priceThb', pl.price_thb,
        'billingInterval', pl.billing_interval,
        'status', case when s.current_period_end <= now() then 'expired' else s.status end,
        'provider', s.provider,
        'currentPeriodEnd', s.current_period_end,
        'cancelAtPeriodEnd', s.cancel_at_period_end
      )
      from public.subscriptions s
      join public.plans pl on pl.id = s.plan_id
      where s.user_id = p_user
    ),
    'isPlus', private.is_plus(p_user)
  );
$$;
