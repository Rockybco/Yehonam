-- 0012: mark a fully refunded order as Refunded.
--
-- The Stripe webhook calls this when it receives charge.refunded for a charge
-- that is fully refunded. Before this migration refunds were only logged, so a
-- refunded order stayed "Paid" in the dashboard.
--
-- Only orders currently 'Paid' are changed, so repeated webhook deliveries are
-- harmless. Stock is NOT restocked here: whether refunded goods come back is a
-- business decision. Use a manual inventory adjustment to restock.
--
-- Safe to run more than once. Recovery: drop function public.mark_order_refunded(text);

create or replace function public.mark_order_refunded(
  p_payment_intent_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_payment_intent_id is null
     or p_payment_intent_id !~ '^pi_[A-Za-z0-9_]+$' then
    raise exception 'A valid payment intent id is required' using errcode = '22023';
  end if;

  update public.orders o
  set payment_status = 'Refunded'
  where o.payment_intent_id = p_payment_intent_id
    and o.payment_status = 'Paid';

  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

revoke all on function public.mark_order_refunded(text) from public, anon, authenticated;
grant execute on function public.mark_order_refunded(text) to service_role;

comment on function public.mark_order_refunded(text) is
  'Sets a Paid order to Refunded after a full refund. Idempotent. Does not restock.';
