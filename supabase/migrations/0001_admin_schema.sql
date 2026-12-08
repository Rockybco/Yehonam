-- Yehonam admin schema (REVIEW ONLY — do not run against production yet).
--
-- Stripe remains the source of truth for products, prices and payments.
-- Supabase stores only admin metadata, categories, inventory movement history,
-- verified order records and store settings.

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text not null default '',
  active boolean not null default true,
  display_order integer not null default 999 check (display_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Exactly two profiles should be provisioned out of band for the approved
-- administrator email addresses. There is no role hierarchy and no signup or
-- invite path in the dashboard; the server allowlist is authoritative.
create table if not exists public.admin_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[A-Za-z0-9_-]{3,40}$'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.product_metadata (
  stripe_product_id text primary key check (stripe_product_id ~ '^prod_[A-Za-z0-9]+$'),
  product_name text not null default '',
  category_id uuid references public.categories(id) on delete restrict,
  stock integer not null default 0 check (stock >= 0),
  low_stock_threshold integer not null default 5 check (low_stock_threshold >= 0),
  featured boolean not null default false,
  hidden boolean not null default false,
  image_url text check (
    image_url is null or image_url ~ '^https?://'
  ),
  display_order integer not null default 999 check (display_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.inventory_movements (
  id bigint generated always as identity primary key,
  stripe_product_id text not null references public.product_metadata(stripe_product_id) on delete restrict,
  previous_quantity integer not null check (previous_quantity >= 0),
  new_quantity integer not null check (new_quantity >= 0),
  quantity_change integer not null,
  reason text not null check (char_length(reason) between 3 and 200),
  movement_type text not null check (
    movement_type in ('manual_adjustment', 'payment_deduction', 'refund_restock', 'correction')
  ),
  admin_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Written only from verified Stripe webhook events in a later phase.
create table if not exists public.orders (
  id text primary key check (id ~ '^cs_(test|live)_[A-Za-z0-9_]+$'),
  payment_status text not null check (
    payment_status in ('Paid', 'Pending', 'Failed', 'Refunded')
  ),
  fulfilment_status text not null default 'Processing' check (
    fulfilment_status in ('Processing', 'Shipped', 'Delivered', 'Cancelled')
  ),
  customer_name text not null default '',
  customer_email text not null default '',
  customer_address text not null default '',
  currency text not null default 'usd',
  amount_total integer not null default 0 check (amount_total >= 0),
  payment_intent_id text,
  placed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.order_lines (
  id bigint generated always as identity primary key,
  order_id text not null references public.orders(id) on delete cascade,
  product_id text check (product_id is null or product_id ~ '^prod_[A-Za-z0-9]+$'),
  name text not null default '',
  quantity integer not null check (quantity > 0),
  unit_price integer not null check (unit_price >= 0)
);

create table if not exists public.store_settings (
  id integer primary key check (id = 1),
  store_name text not null default 'Yehonam Suds, Hair & Body',
  support_email text not null default '',
  default_low_stock_threshold integer not null default 5 check (default_low_stock_threshold >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.store_settings (id)
values (1)
on conflict (id) do nothing;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists categories_touch_updated_at on public.categories;
create trigger categories_touch_updated_at
before update on public.categories
for each row execute function public.touch_updated_at();

drop trigger if exists admin_profiles_touch_updated_at on public.admin_profiles;
create trigger admin_profiles_touch_updated_at
before update on public.admin_profiles
for each row execute function public.touch_updated_at();

drop trigger if exists product_metadata_touch_updated_at on public.product_metadata;
create trigger product_metadata_touch_updated_at
before update on public.product_metadata
for each row execute function public.touch_updated_at();

drop trigger if exists orders_touch_updated_at on public.orders;
create trigger orders_touch_updated_at
before update on public.orders
for each row execute function public.touch_updated_at();

drop trigger if exists store_settings_touch_updated_at on public.store_settings;
create trigger store_settings_touch_updated_at
before update on public.store_settings
for each row execute function public.touch_updated_at();

-- Atomic manual adjustments: lock the row, validate the result, write history,
-- then update quantity. Called with the service role key from /api/admin/inventory.
create or replace function public.adjust_inventory(
  p_stripe_product_id text,
  p_change integer,
  p_reason text,
  p_movement_type text,
  p_admin_user_id uuid
)
returns table (quantity_on_hand integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_previous integer;
  v_next integer;
begin
  if p_change = 0 then
    raise exception 'Inventory change must not be zero' using errcode = '22023';
  end if;

  if p_movement_type not in ('manual_adjustment', 'correction') then
    raise exception 'Invalid movement type' using errcode = '22023';
  end if;

  select stock into v_previous
  from public.product_metadata
  where stripe_product_id = p_stripe_product_id
  for update;

  if not found then
    raise exception 'Product metadata not found' using errcode = 'P0002';
  end if;

  v_next := v_previous + p_change;
  if v_next < 0 then
    raise exception 'Adjustment would make stock negative' using errcode = '23514';
  end if;

  insert into public.inventory_movements (
    stripe_product_id,
    previous_quantity,
    new_quantity,
    quantity_change,
    reason,
    movement_type,
    admin_user_id
  )
  values (
    p_stripe_product_id,
    v_previous,
    v_next,
    p_change,
    p_reason,
    p_movement_type,
    p_admin_user_id
  );

  update public.product_metadata
  set stock = v_next
  where stripe_product_id = p_stripe_product_id;

  return query select v_next;
end;
$$;

revoke all on function public.adjust_inventory(text, integer, text, text, uuid) from public;
grant execute on function public.adjust_inventory(text, integer, text, text, uuid) to service_role;

-- The API reads this view instead of joining movement tables on every request.
-- security_invoker prevents the view from bypassing RLS on the base tables.
create or replace view public.admin_inventory_movements
with (security_invoker = true) as
select
  m.id,
  m.stripe_product_id as product_id,
  coalesce(nullif(pm.product_name, ''), m.stripe_product_id) as product_name,
  m.previous_quantity,
  m.new_quantity,
  m.quantity_change as change,
  m.reason,
  m.movement_type,
  m.admin_user_id,
  m.created_at
from public.inventory_movements m
left join public.product_metadata pm on pm.stripe_product_id = m.stripe_product_id;

-- Deny direct browser reads. Only the service-role server route uses this view.
revoke all on public.admin_inventory_movements from public, anon, authenticated;
grant select on public.admin_inventory_movements to service_role;

-- product_name is a display-only copy synchronized from Stripe by the future
-- admin sync job. Stripe remains authoritative for the product itself.
comment on view public.admin_inventory_movements is
  'Stock movement history for the admin API with display product names.';
