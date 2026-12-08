-- 0011: deduct stock when a verified paid order is recorded.
--
-- Before this migration a paid order never changed stock. record_verified_order
-- now deducts stock for every tracked product on the order, in the same
-- transaction that inserts the order.
--
-- Rules:
--   * Only runs when the order row is newly inserted, so a duplicate Stripe
--     webhook delivery cannot deduct twice. A partial unique index on
--     (order_id, stripe_product_id) for payment deductions backs this up.
--   * Products without a product_metadata row are untracked and are skipped.
--   * Stock never goes negative. If a customer paid for more than was in stock
--     (two buyers racing for the last unit), stock is set to zero, the missing
--     quantity is stored in order_lines.inventory_shortfall, and the webhook
--     still succeeds. The payment already happened, so failing here would only
--     make Stripe retry forever. The owner decides whether to restock, backorder
--     or refund.
--   * Every deduction writes an inventory_movements row (movement_type
--     'payment_deduction') that names the order.
--   * Rows are locked in product-id order so two orders cannot deadlock.
--
-- Depends on 0001 and 0007. Safe to run more than once.
--
-- Recovery: restore the 0007 definition of record_verified_order, then
--   drop index if exists public.inventory_movements_order_product_deduction;
--   alter table public.inventory_movements drop column if exists order_id;
--   alter table public.order_lines drop column if exists inventory_shortfall;
-- Stock already deducted is not restored automatically; use manual adjustments.

alter table public.inventory_movements
  add column if not exists order_id text references public.orders(id) on delete set null;

alter table public.order_lines
  add column if not exists inventory_shortfall integer not null default 0
  check (inventory_shortfall >= 0);

create unique index if not exists inventory_movements_order_product_deduction
  on public.inventory_movements (order_id, stripe_product_id)
  where movement_type = 'payment_deduction' and order_id is not null;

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
  v_item record;
  v_stock integer;
  v_deduct integer;
  v_short integer;
  v_order_id text := p_order->>'id';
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
    v_order_id,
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
        v_order_id,
        nullif(v_line->>'product_id', ''),
        nullif(v_line->>'stripe_price_id', ''),
        coalesce(nullif(v_line->>'name', ''), 'Item'),
        greatest(1, coalesce((v_line->>'quantity')::integer, 1)),
        coalesce((v_line->>'unit_price')::integer, 0),
        coalesce((v_line->>'amount_total')::integer, 0),
        lower(coalesce(nullif(v_line->>'currency', ''), p_order->>'currency', 'usd'))
      );
    end loop;

    -- Deduct stock per product (several lines can share one product when the
    -- product has more than one price).
    for v_item in
      select ol.product_id, sum(ol.quantity)::integer as qty
      from public.order_lines ol
      where ol.order_id = v_order_id
        and ol.product_id is not null
      group by ol.product_id
      order by ol.product_id
    loop
      select pm.stock into v_stock
      from public.product_metadata pm
      where pm.stripe_product_id = v_item.product_id
      for update;

      if found then
        v_deduct := least(v_stock, v_item.qty);
        v_short := v_item.qty - v_deduct;

        if v_deduct > 0 then
          insert into public.inventory_movements (
            stripe_product_id,
            previous_quantity,
            new_quantity,
            quantity_change,
            reason,
            movement_type,
            admin_user_id,
            order_id
          )
          values (
            v_item.product_id,
            v_stock,
            v_stock - v_deduct,
            -v_deduct,
            left(
              'Sold in order ' || v_order_id
              || case when v_short > 0 then ' (short by ' || v_short::text || ')' else '' end,
              200
            ),
            'payment_deduction',
            null,
            v_order_id
          );

          update public.product_metadata pm
          set stock = v_stock - v_deduct
          where pm.stripe_product_id = v_item.product_id;
        end if;

        if v_short > 0 then
          update public.order_lines ol
          set inventory_shortfall = v_short
          where ol.id = (
            select min(x.id)
            from public.order_lines x
            where x.order_id = v_order_id
              and x.product_id = v_item.product_id
          );
        end if;
      end if;
    end loop;
  end if;

  return v_inserted;
end;
$$;

revoke all on function public.record_verified_order(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_verified_order(jsonb, jsonb) to service_role;

comment on function public.record_verified_order(jsonb, jsonb) is
  'Atomic, idempotent order, order-line and stock-deduction write for verified paid Stripe Checkout Sessions.';
