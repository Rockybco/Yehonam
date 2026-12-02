-- Verified Stripe order persistence (REVIEW ONLY — do not run against production yet).
--
-- Depends on 0001_admin_schema.sql and 0002_admin_rls_storage.sql. The webhook
-- calls public.record_verified_order with the service role key only. The
-- Checkout Session ID is public.orders.id (the primary key), which makes it the
-- unique idempotency key. Duplicate deliveries insert no order and no lines.
-- Inventory is deliberately not adjusted by this migration.

alter table public.orders
  add column if not exists customer_phone text,
  add column if not exists shipping_name text,
  add column if not exists shipping_address_line1 text,
  add column if not exists shipping_address_line2 text,
  add column if not exists shipping_city text,
  add column if not exists shipping_state text,
  add column if not exists shipping_postal_code text,
  add column if not exists shipping_country text,
  add column if not exists amount_subtotal integer not null default 0 check (amount_subtotal >= 0),
  add column if not exists amount_discount integer not null default 0 check (amount_discount >= 0),
  add column if not exists amount_tax integer not null default 0 check (amount_tax >= 0),
  add column if not exists amount_shipping integer not null default 0 check (amount_shipping >= 0),
  add column if not exists payment_intent_status text,
  add column if not exists payment_method_type text,
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_payment_status text;

alter table public.order_lines
  add column if not exists stripe_price_id text check (
    stripe_price_id is null or stripe_price_id ~ '^price_[A-Za-z0-9]+$'
  ),
  add column if not exists amount_total integer not null default 0 check (amount_total >= 0),
  add column if not exists currency text not null default 'usd' check (
    lower(currency) ~ '^[a-z]{3}$'
  );

comment on column public.orders.id is
  'Stripe Checkout Session ID; unique idempotency key for verified webhook order creation.';

create or replace function public.record_verified_order(
  p_order jsonb,
  p_lines jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inserted boolean := false;
  v_line jsonb;
begin
  if p_order is null or jsonb_typeof(p_order) <> 'object' then
    raise exception 'Order payload must be an object' using errcode = '22023';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Order lines payload must be an array' using errcode = '22023';
  end if;

  insert into public.orders (
    id,
    payment_status,
    fulfilment_status,
    customer_name,
    customer_email,
    customer_phone,
    customer_address,
    shipping_name,
    shipping_address_line1,
    shipping_address_line2,
    shipping_city,
    shipping_state,
    shipping_postal_code,
    shipping_country,
    currency,
    amount_total,
    amount_subtotal,
    amount_discount,
    amount_tax,
    amount_shipping,
    payment_intent_id,
    payment_intent_status,
    payment_method_type,
    stripe_customer_id,
    stripe_payment_status,
    placed_at
  )
  values (
    p_order->>'id',
    'Paid',
    'Processing',
    coalesce(p_order->>'customer_name', ''),
    coalesce(p_order->>'customer_email', ''),
    nullif(p_order->>'customer_phone', ''),
    coalesce(p_order->>'customer_address', ''),
    nullif(p_order->>'shipping_name', ''),
    nullif(p_order->>'shipping_address_line1', ''),
    nullif(p_order->>'shipping_address_line2', ''),
    nullif(p_order->>'shipping_city', ''),
    nullif(p_order->>'shipping_state', ''),
    nullif(p_order->>'shipping_postal_code', ''),
    nullif(p_order->>'shipping_country', ''),
    lower(coalesce(p_order->>'currency', 'usd')),
    coalesce((p_order->>'amount_total')::integer, 0),
    coalesce((p_order->>'amount_subtotal')::integer, 0),
    coalesce((p_order->>'amount_discount')::integer, 0),
    coalesce((p_order->>'amount_tax')::integer, 0),
    coalesce((p_order->>'amount_shipping')::integer, 0),
    nullif(p_order->>'payment_intent_id', ''),
    nullif(p_order->>'payment_intent_status', ''),
    nullif(p_order->>'payment_method_type', ''),
    nullif(p_order->>'stripe_customer_id', ''),
    coalesce(nullif(p_order->>'stripe_payment_status', ''), 'paid'),
    coalesce((p_order->>'placed_at')::timestamptz, now())
  )
  on conflict (id) do nothing;

  v_inserted := found;

  if v_inserted then
    for v_line in select value from jsonb_array_elements(p_lines)
    loop
      insert into public.order_lines (
        order_id,
        product_id,
        stripe_price_id,
        name,
        quantity,
        unit_price,
        amount_total,
        currency
      )
      values (
        p_order->>'id',
        nullif(v_line->>'product_id', ''),
        nullif(v_line->>'stripe_price_id', ''),
        coalesce(nullif(v_line->>'name', ''), 'Item'),
        greatest(1, coalesce((v_line->>'quantity')::integer, 1)),
        coalesce((v_line->>'unit_price')::integer, 0),
        coalesce((v_line->>'amount_total')::integer, 0),
        lower(coalesce(nullif(v_line->>'currency', ''), p_order->>'currency', 'usd'))
      );
    end loop;
  end if;

  return v_inserted;
end;
$$;

revoke all on function public.record_verified_order(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_verified_order(jsonb, jsonb) to service_role;

comment on function public.record_verified_order(jsonb, jsonb) is
  'Atomic, idempotent order and order-line insert for verified paid Stripe Checkout Sessions.';
