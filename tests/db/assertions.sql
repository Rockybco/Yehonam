\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = notice;

-- ---------- fixtures ----------
truncate auth.users cascade;
insert into auth.users(id, email, email_confirmed_at) values
  ('11111111-1111-4111-8111-111111111111', 'owner@example.test', now()),
  ('22222222-2222-4222-8222-222222222222', 'admin@example.test', now()),
  ('33333333-3333-4333-8333-333333333333', 'stranger@example.test', now());

select * from public.bootstrap_initial_owner('11111111-1111-4111-8111-111111111111', 'owner-1');

insert into public.categories (id, name, slug) values
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Haircare', 'haircare')
on conflict (id) do nothing;

-- ---------- 0009 slug ----------
select public._check('slug column exists and is NOT NULL',
  exists (select 1 from information_schema.columns
          where table_schema='public' and table_name='categories' and column_name='slug' and is_nullable='NO'));
select public._check('slug rejects bad format',
  public._sqlstate_of($$insert into public.categories(name, slug) values ('X Bad', 'Bad Slug')$$) = '23514');
select public._check('slug rejects duplicates',
  public._sqlstate_of($$insert into public.categories(name, slug) values ('Dup', 'haircare')$$) = '23505');
select public._check('slug rejects over-length (41 chars)',
  public._sqlstate_of($$insert into public.categories(name, slug) values ('Long', repeat('a', 41))$$) = '23514');

-- ---------- 0010 membership functions ----------
insert into public.admin_invitations(id, email, token_hash, status, expires_at, invited_by)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'admin@example.test', repeat('a', 64), 'pending',
        now() + interval '10 minutes', '11111111-1111-4111-8111-111111111111');

select public._check('accept_admin_invitation rejects wrong email (42501)',
  public._sqlstate_of($$select * from public.accept_admin_invitation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', repeat('a',64), '33333333-3333-4333-8333-333333333333', 'stranger@example.test', 'stranger-1')$$) = '42501');
select public._check('accept_admin_invitation rejects wrong token (42501)',
  public._sqlstate_of($$select * from public.accept_admin_invitation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', repeat('b',64), '22222222-2222-4222-8222-222222222222', 'admin@example.test', 'admin-2')$$) = '42501');
select public._check('accept_admin_invitation succeeds and returns the admin row',
  (select count(*) = 1 and bool_and(role = 'admin') from public.accept_admin_invitation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', repeat('a',64), '22222222-2222-4222-8222-222222222222', 'admin@example.test', 'admin-2')));
select public._check('accepted invitation creates an active admin profile',
  exists (select 1 from public.admin_profiles where user_id='22222222-2222-4222-8222-222222222222' and active and role='admin'));
select public._check('accepted invitation cannot be reused (23505)',
  public._sqlstate_of($$select * from public.accept_admin_invitation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', repeat('a',64), '22222222-2222-4222-8222-222222222222', 'admin@example.test', 'admin-2')$$) = '23505');

insert into public.admin_invitations(id, email, token_hash, status, expires_at, invited_by, created_at)
values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'late@example.test', repeat('c', 64), 'pending',
        now() - interval '1 minute', '11111111-1111-4111-8111-111111111111', now() - interval '16 minutes');
select public._check('expired invitation is rejected (22023)',
  public._sqlstate_of($$select * from public.accept_admin_invitation('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', repeat('c',64), '33333333-3333-4333-8333-333333333333', 'late@example.test', 'late-3')$$) = '22023');

select public._check('non-owner cannot revoke (42501)',
  public._sqlstate_of($$select * from public.revoke_admin_membership('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', null)$$) = '42501');
select public._check('owner cannot be revoked (42501)',
  public._sqlstate_of($$select * from public.revoke_admin_membership('11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', null)$$) = '42501');
select public._check('owner can revoke an admin',
  (select count(*) = 1 and bool_and(active = false) from public.revoke_admin_membership('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'admin@example.test')));
select public._check('revoked admin is inactive',
  exists (select 1 from public.admin_profiles where user_id='22222222-2222-4222-8222-222222222222' and active = false));
select public._check('revoking twice is rejected (22023)',
  public._sqlstate_of($$select * from public.revoke_admin_membership('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', null)$$) = '22023');

-- ---------- inventory fixtures ----------
update public.admin_profiles set active = true where user_id = '11111111-1111-4111-8111-111111111111';
select * from public.create_product_metadata('prod_AAA', 'Shea Butter', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 10, 2, false, false, null, 1, '11111111-1111-4111-8111-111111111111');
select * from public.create_product_metadata('prod_BBB', 'Black Soap',  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',  1, 2, false, false, null, 2, '11111111-1111-4111-8111-111111111111');
select * from public.create_product_metadata('prod_CCC', 'Empty Item',  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',  0, 2, false, false, null, 3, '11111111-1111-4111-8111-111111111111');

create or replace function public._line(p_product text, p_price text, p_qty int)
returns jsonb language sql as $$
  select jsonb_build_object('product_id', p_product, 'stripe_price_id', p_price, 'name', 'Item ' || coalesce(p_product,'none'),
    'quantity', p_qty, 'unit_price', 1000, 'amount_total', 1000 * p_qty, 'currency', 'usd') $$;

-- ---------- 0011 stock deduction ----------
select public._check('order insert returns true',
  public.record_verified_order('{"id":"cs_test_one","amount_total":3000,"payment_intent_id":"pi_one"}'::jsonb,
    jsonb_build_array(public._line('prod_AAA','price_1',3))) is true);
select public._check('stock deducted 10 -> 7', (select stock from public.product_metadata where stripe_product_id='prod_AAA') = 7);
select public._check('one payment_deduction movement names the order',
  (select count(*) = 1 and bool_and(order_id = 'cs_test_one' and quantity_change = -3 and previous_quantity = 10 and new_quantity = 7 and admin_user_id is null)
   from public.inventory_movements where movement_type='payment_deduction' and stripe_product_id='prod_AAA'));

select public._check('duplicate delivery returns false',
  public.record_verified_order('{"id":"cs_test_one","amount_total":3000,"payment_intent_id":"pi_one"}'::jsonb,
    jsonb_build_array(public._line('prod_AAA','price_1',3))) is false);
select public._check('duplicate delivery does not deduct again', (select stock from public.product_metadata where stripe_product_id='prod_AAA') = 7);
select public._check('duplicate delivery adds no movement and no lines',
  (select count(*) from public.inventory_movements where movement_type='payment_deduction' and stripe_product_id='prod_AAA') = 1
  and (select count(*) from public.order_lines where order_id='cs_test_one') = 1);
select public._check('unique index blocks a second deduction for the same order and product',
  public._sqlstate_of($$insert into public.inventory_movements(stripe_product_id, previous_quantity, new_quantity, quantity_change, reason, movement_type, order_id)
    values ('prod_AAA', 7, 4, -3, 'dup attempt', 'payment_deduction', 'cs_test_one')$$) = '23505');

select public._check('two prices of one product are summed into one deduction',
  public.record_verified_order('{"id":"cs_test_two","amount_total":3000}'::jsonb,
    jsonb_build_array(public._line('prod_AAA','price_1',1), public._line('prod_AAA','price_2',2))) is true);
select public._check('stock 7 -> 4 after 1 + 2 units', (select stock from public.product_metadata where stripe_product_id='prod_AAA') = 4);
select public._check('exactly one movement for that order and product',
  (select count(*) from public.inventory_movements where order_id='cs_test_two' and stripe_product_id='prod_AAA') = 1);

select public._check('selling more than stock does not raise',
  public.record_verified_order('{"id":"cs_test_short","amount_total":3000}'::jsonb,
    jsonb_build_array(public._line('prod_BBB','price_3',3))) is true);
select public._check('shortfall: stock floors at 0 (was 1, sold 3)', (select stock from public.product_metadata where stripe_product_id='prod_BBB') = 0);
select public._check('shortfall: 2 units flagged on the order line',
  (select sum(inventory_shortfall) from public.order_lines where order_id='cs_test_short') = 2);
select public._check('shortfall: movement records only the 1 unit actually removed',
  (select count(*) = 1 and bool_and(quantity_change = -1 and new_quantity = 0 and reason like '%short by 2%')
   from public.inventory_movements where order_id='cs_test_short'));

select public.record_verified_order('{"id":"cs_test_zero","amount_total":2000}'::jsonb,
    jsonb_build_array(public._line('prod_CCC','price_4',2))) as zero_inserted \gset
select public._check('zero stock: order accepted', :'zero_inserted' = 't');
select public._check('zero stock: full shortfall flagged, no movement written',
  (select sum(inventory_shortfall) from public.order_lines where order_id='cs_test_zero') = 2
  and not exists (select 1 from public.inventory_movements where order_id='cs_test_zero'));

select public.record_verified_order('{"id":"cs_test_untracked","amount_total":2000}'::jsonb,
    jsonb_build_array(public._line('prod_NOPE','price_5',2), public._line(null,'price_6',1))) as untracked_inserted \gset
select public._check('untracked product and null-product line: order accepted', :'untracked_inserted' = 't');
select public._check('untracked product and null-product line: lines kept, nothing deducted',
  (select count(*) from public.order_lines where order_id='cs_test_untracked') = 2
  and not exists (select 1 from public.inventory_movements where order_id='cs_test_untracked'));

select public._check('stock never negative anywhere',
  not exists (select 1 from public.product_metadata where stock < 0));
select public._check('movement chain is consistent (previous + change = new)',
  not exists (select 1 from public.inventory_movements where previous_quantity + quantity_change <> new_quantity));
select public._check('payload validation still enforced (22023)',
  public._sqlstate_of($$select public.record_verified_order('[]'::jsonb, '[]'::jsonb)$$) = '22023');

-- ---------- 0012 refund status ----------
select public._check('full refund marks a Paid order Refunded', public.mark_order_refunded('pi_one') is true);
select public._check('order is Refunded', (select payment_status from public.orders where id='cs_test_one') = 'Refunded');
select public._check('second refund event is a no-op (false)', public.mark_order_refunded('pi_one') is false);
select public._check('unknown payment intent is a no-op (false)', public.mark_order_refunded('pi_missing') is false);
select public._check('refund does NOT restock', (select stock from public.product_metadata where stripe_product_id='prod_AAA') = 4);
select public._check('invalid payment intent id rejected (22023)', public._sqlstate_of($$select public.mark_order_refunded('nope')$$) = '22023');

-- ---------- permissions and RLS ----------
set role anon;
select public._check('anon cannot execute record_verified_order',
  public._sqlstate_of($$select public.record_verified_order('{"id":"cs_test_x"}'::jsonb, '[]'::jsonb)$$) = '42501');
select public._check('anon cannot execute mark_order_refunded',
  public._sqlstate_of($$select public.mark_order_refunded('pi_one')$$) = '42501');
select public._check('anon sees no orders (RLS)', (select count(*) from public.orders) = 0);
select public._check('anon sees no product metadata (RLS)', (select count(*) from public.product_metadata) = 0);
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', false);
select public._check('non-admin authenticated user sees no orders', (select count(*) from public.orders) = 0);
select public._check('non-admin cannot execute revoke_admin_membership',
  public._sqlstate_of($$select * from public.revoke_admin_membership('33333333-3333-4333-8333-333333333333','11111111-1111-4111-8111-111111111111',null)$$) = '42501');
select public._check('non-admin cannot execute accept_admin_invitation',
  public._sqlstate_of($$select * from public.accept_admin_invitation('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', repeat('c',64),'33333333-3333-4333-8333-333333333333','late@example.test','x-1')$$) = '42501');
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
select public._check('active admin can read orders through RLS', (select count(*) from public.orders) >= 1);
select public._check('active admin cannot insert orders directly',
  public._sqlstate_of($$insert into public.orders(id, payment_status) values ('cs_test_direct','Paid')$$) in ('42501','42501'));
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---------- summary ----------
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from public._t \gset
\echo RESULT passed=:passed failed=:failed
