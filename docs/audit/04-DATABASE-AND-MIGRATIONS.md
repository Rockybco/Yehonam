# Database and Migration Report

I did not connect to any external database. Everything below was run on a local PostgreSQL 16 server using a small stand-in for the Supabase-managed pieces (roles, `auth.users`, `auth.uid()`, `storage.*`). That stand-in is not Supabase, so a few Supabase-specific behaviours (for example how `auth.users` rows are created, or storage policy evaluation) are not covered.

## Existing schema issues found

| Issue | Evidence |
|---|---|
| `categories.slug` is used by code but never created | Locally verified |
| `accept_admin_invitation` fails with an ambiguous column error | Locally verified |
| `revoke_admin_membership` fails with an ambiguous column error | Locally verified |
| `payment_deduction` and `refund_restock` movement types exist but nothing wrote them; stock never changed on sale | Locally verified |
| Headers in migrations 0001 to 0008 say "review only, do not run against production yet" or "staging only". These are historical notes; I did not edit old migrations. They make it unclear what has been applied where. | Code-confirmed |

Checked and found fine: all eight original migrations apply in order on an empty database and re-apply without error; `bootstrap_initial_owner` and `transfer_admin_ownership` run correctly; `create_product_metadata` and `adjust_inventory` behave correctly including the negative-stock refusal; RLS blocks `anon` and non-admin users from orders and product metadata; an active admin can read orders but cannot insert them directly.

## New migrations

| File | What it does | Safe to re-run |
|---|---|---|
| `0009_categories_slug.sql` | Adds `categories.slug`, backfills, adds NOT NULL, format check and unique index | Yes |
| `0010_fix_membership_function_ambiguity.sql` | Replaces `accept_admin_invitation` and `revoke_admin_membership` | Yes |
| `0011_order_inventory_deduction.sql` | Adds `inventory_movements.order_id`, `order_lines.inventory_shortfall`, a unique index, and replaces `record_verified_order` with a version that deducts stock | Yes |
| `0012_order_refund_status.sql` | Adds `mark_order_refunded` | Yes |

No migration drops a table or column or deletes data. Each file has a "Recovery" note in its header. No existing migration file was modified.

## Required execution order

`0001` through `0012`, in numeric order, in the Supabase SQL editor (or `supabase db push` if you use the CLI). Apply to the staging project first.

Apply the migrations BEFORE deploying this code to that project. The new code reads `order_lines.inventory_shortfall` (0011) and `categories.slug` (0009); the orders list and the category list would fail until those exist.

## Find out what is already applied (before you run anything)

Run these in the SQL editor of each project. They only read.

```sql
-- 0009 applied? (1 row means yes)
select column_name from information_schema.columns
where table_schema='public' and table_name='categories' and column_name='slug';

-- 0011 applied? (1 row means yes)
select column_name from information_schema.columns
where table_schema='public' and table_name='order_lines' and column_name='inventory_shortfall';

-- 0012 applied? (1 row means yes)
select proname from pg_proc where proname = 'mark_order_refunded';

-- Which of the original objects exist?
select proname from pg_proc
where proname in ('bootstrap_initial_owner','accept_admin_invitation','revoke_admin_membership',
                  'transfer_admin_ownership','create_product_metadata','adjust_inventory',
                  'record_verified_order')
order by proname;
select table_name from information_schema.tables
where table_schema='public' order by table_name;
```

If `0001` to `0008` objects are missing on a project, run those first. Because every migration is idempotent, running a file that was already applied is safe.

## Manual actions you must take

1. Back up the Production project first (Supabase dashboard, Database, Backups). Whether point-in-time recovery is available depends on your Supabase plan and I cannot see it.
2. After `0009`, review the slugs and compare them with the storefront filter keys and with the `category` value stored in Stripe product metadata:

   ```sql
   select name, slug from public.categories order by display_order, name;
   ```

   The storefront uses `haircare`, `bodycare`, `skincare`, `babycare`, `homecare`. If a name such as "Hair Care" produced `hair-care`, fix it before using the dashboard:

   ```sql
   update public.categories set slug = 'haircare' where slug = 'hair-care';
   ```

3. Stock for orders placed before `0011` was never deducted. Do a physical stock count and set each product's stock with a manual adjustment in the dashboard.
4. After `0011`, test one Preview purchase and check that stock dropped by the quantity bought (see the testing checklist).

## Risks to review before applying

| Risk | Detail |
|---|---|
| Slug backfill | Review step 2 above. A wrong slug does not break anything immediately, but filtering by category would not match products tagged in Stripe with another key. |
| Function replacement | `record_verified_order` is replaced in place. Its signature and return value (true when a new order was inserted) are unchanged, so the webhook needs no coordination, but a webhook delivered during the few milliseconds of the replace is not at risk because function replacement is atomic. |
| Overselling | When two customers buy the last unit at the same time, stock is set to 0 and the extra units are recorded as a shortfall on the order. Check the dashboard for "Stock short by" badges and decide whether to restock, backorder or refund. |
| Refunds do not restock | Deliberate. Use a manual adjustment if the goods come back. |
| Orders created before 0011 | They have no deduction and no `order_id` on movements. Nothing breaks; the numbers just start correct from the migration onwards. |

## What the local database tests cover

`npm run test:db` (needs a local PostgreSQL server and a role that can create databases):

- A. every migration applies to an empty database, in order.
- B. every migration re-applies without error.
- C. 51 assertions on slug rules, both membership functions, stock deduction, duplicates, shortfall, refund status, execute permissions and RLS for `anon`, a non-admin user and an active admin.
- D. upgrade path: the original schema with data, then `0009` to `0012`.
- E. concurrency: two simultaneous buyers of the last unit, and one webhook delivered three times at once.

Not covered: storage bucket policies in a real Supabase project, Supabase Auth behaviour, and performance on large tables.
