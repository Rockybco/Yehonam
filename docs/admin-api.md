# Admin dashboard integration

This document describes the integration work on `feature/admin-dashboard-integration`.
Nothing in this phase deploys, applies migrations, writes to Stripe, or changes
customer/order data.

## Architecture

- One Vercel project and one domain (`https://yehonam.com`).
- The storefront remains static HTML/CSS/JS. No storefront file was changed.
- The dashboard is an isolated Vite/React build under `admin/`, emitted to
  `admin/dist` with base `/admin/dist/`.
- `/admin` and `/admin/*` fall back to `admin/dist/index.html`; hashed assets
  are served directly from `/admin/dist/assets/*`.
- Routing is path-based (`/admin/products`, `/admin/login`,
  `/admin/forgot-password`, `/admin/reset-password`,
  `/admin/accept-invite`) so Supabase Auth recovery links work.
- Dashboard CSS is scoped under `#admin-root` and `#admin-body`. Storefront
  selectors are untouched.
- Browser code receives only `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_ANON_KEY`. The service role key is read only by serverless
  functions.

## Routes

All `/api/admin/*` routes verify the Supabase access token on the server, then
check `admin_profiles` for an active `owner` or `admin` role. Mutating requests
with an `Origin` header must match `SITE_URL` or `VERCEL_URL`.

| Route | Methods | Source of truth | Current state |
|---|---|---|---|
| `/api/admin/session` | GET | Supabase Auth + `admin_profiles` | Ready; returns the verified profile. |
| `/api/admin/products` | GET | Stripe Products/Prices + `product_metadata` | Ready read-only. Includes all products, including archived ones, with no usable price shown as `0`. |
| `/api/admin/products` | POST/PATCH/DELETE | Stripe Products/Prices | Intentionally returns `501`. No Stripe write is executed. |
| `/api/admin/categories` | GET/POST/PATCH/DELETE | Supabase `categories` | Ready; metadata only, no Stripe writes. |
| `/api/admin/orders` | GET | Supabase `orders` + `order_lines` | Ready; reads verified order records. |
| `/api/admin/orders` | PATCH | Supabase `orders` | Ready; only `fulfilment_status` is editable. Payment status is webhook-owned. |
| `/api/admin/inventory` | POST | Supabase `adjust_inventory()` | Ready; atomic adjustment plus movement history. |
| `/api/admin/inventory-movements` | GET | Supabase `admin_inventory_movements` | Ready; previous quantity, change, new quantity, reason and timestamp. |
| `/api/admin/settings` | GET/PATCH | Supabase `store_settings` | Ready. |
| `/api/admin/profile` | PATCH | Supabase `admin_profiles` | Ready; username only. |
| `/api/admin/invites` | POST | Supabase Auth admin invite | Ready but requires Supabase/Resend configuration. Invite-only; role is fixed to `admin`. |
| `/api/admin/product-image` | POST | Supabase Storage signed upload URL | Ready; browser uploads directly with a short-lived token. |

## Stripe administration design

Future product write support should follow this sequence:

1. Create a separate restricted key with **Products Write** and **Prices Write**
   scopes only. Do not broaden the existing storefront key.
2. Store it as server-only `STRIPE_ADMIN_SECRET_KEY`.
3. Create/update the Stripe product server-side with metadata mapped to
   Supabase `product_metadata` (`category_id`, `stock`, thresholds, featured,
   hidden, image URL, display order).
4. Because Stripe `Price.unit_amount` is immutable, a price change requires
   creating a new active one-time USD Price, setting it as the product default,
   then archiving the old Price only after review. Historical order amounts and
   old Price IDs must remain readable.
5. Archive products with `active: false`; never permanently delete products.
6. Keep checkout validation unchanged: every Price must be active, one-time,
   USD and linked to an active product.

The current routes deliberately stop before step 1. `lib/admin-api.js`
`assertStripeWritesDisabled()` returns `501` for all Stripe product mutations.

## Supabase setup required before enabling

1. Create the Supabase project (owner action).
2. Apply `supabase/migrations/0001_admin_schema.sql` and
   `0002_admin_rls_storage.sql` in a non-production project first.
3. In Supabase Auth, enable email auth, disable public signups, configure Resend
   SMTP, and add redirect URLs:
   - `https://yehonam.com/admin/accept-invite`
   - `https://yehonam.com/admin/reset-password`
   - The equivalent paths for any Vercel preview URLs that need admin access.
4. Create the first owner profile directly in Supabase Auth plus
   `admin_profiles`; all subsequent admins are invite-only.
5. Set the Vercel variables listed in `.env.example`.

Password recovery uses Supabase `resetPasswordForEmail` with the redirect above.
There is no custom reset token flow and no change to Hostinger order email.

## Local commands

```bash
npm install
npm run typecheck
npm run build
npm test
npm run dev         # Vercel dev server on port 3000, for /api/admin/*
npm run dev:admin   # standalone dashboard dev server, proxies /api to port 3000
```

`npm test` includes the existing storefront API/email suite and the new admin
integration checks. All tests are mocked; no credentials are needed.

## Decisions still needed

- Confirm the Supabase project and who will be the initial owner.
- Confirm Resend SMTP details in Supabase (not in application env vars).
- Confirm whether non-owner admins may invite other admins (currently yes, with
  role fixed to `admin`).
- Obtain a restricted Stripe admin key with Products Write and Prices Write
  scopes before enabling product CRUD. Do not use the storefront key.
- Review and apply the SQL migrations in a controlled project.
- Review the catalogue audit in `docs/stripe-catalogue-audit.md` using the
  deployed diagnostic logs before changing `api/get-products.js`.
