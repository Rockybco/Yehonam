-- 0013: exact refund amounts and a log of statement sends.
-- Safe to run more than once.

alter table public.orders
  add column if not exists refunded_amount integer not null default 0;

alter table public.orders
  drop constraint if exists orders_refunded_amount_nonnegative;
alter table public.orders
  add constraint orders_refunded_amount_nonnegative check (refunded_amount >= 0);

create table if not exists public.statement_sends (
  id uuid primary key default gen_random_uuid(),
  sent_by uuid not null references auth.users(id) on delete set null,
  recipient_email text not null check (char_length(recipient_email) between 3 and 320),
  period_start date not null,
  period_end date not null,
  order_count integer not null default 0,
  total_amount integer not null default 0,
  status text not null check (status in ('sent', 'failed')),
  created_at timestamptz not null default now(),
  check (period_end >= period_start)
);

alter table public.statement_sends enable row level security;
revoke all on public.statement_sends from public, anon, authenticated;
grant select, insert on public.statement_sends to service_role;

-- Recovery: alter table public.orders drop column if exists refunded_amount;
--           drop table if exists public.statement_sends;