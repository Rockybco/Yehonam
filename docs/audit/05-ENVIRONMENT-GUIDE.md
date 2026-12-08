# Environment Configuration Guide

No secret values appear anywhere in these documents. "Secret" means the value must never be committed, logged or sent to the browser.

Vercel sets `VERCEL_ENV` itself (`production`, `preview` or `development`). It is unset on a laptop and in the test runner; the code treats that as "local".

## Credential exposure (read first)

What I found in the ZIP you uploaded (code-confirmed, values never printed):

1. Real credential files were inside the archive: `.env.local`, `.env.preview.local`, `.env.production.local`, `admin/.env.local`, plus `.vercel/project.json`.
2. `.env.local` contains a Supabase server key (service-role level) and a Vercel OIDC token. The other pulled files show Vercel-masked placeholders for sensitive values.
3. I checked the git history: none of these files was ever committed. Your `.gitignore` is doing its job.
4. `.env.local` and `admin/.env.local` carry the same Supabase project URL as the Production-scoped file. Preview uses a different project. Local development therefore appears to run against the Production database. I cannot tell from the ZIP which Supabase project you consider "staging".

What I did: none of those files is in the deliverable ZIP. I scanned the deliverable for secret-like strings and found none.

What you should do:

- If that archive was shared with anyone or uploaded anywhere other than a place you control, rotate the Supabase service-role key for the project in `.env.local` and treat the Vercel OIDC token as expired (they are short-lived, but do not rely on that).
- In Supabase, confirm which project is Production and which is staging. Point your local `.env.local` at the staging project, never at Production.
- Keep real env files outside the folder you zip.

## Variable reference

Columns: Preview and Production show what each scope needs. "Where" lists the files that read it.

| Variable | Purpose | Required | Preview | Production | Secret | Where |
|---|---|---|---|---|---|---|
| `STRIPE_SECRET_KEY` | Checkout, catalogue, order verification, webhook | Yes | Test-mode key (`sk_test_` or `rk_test_`) | Live-mode key. A live key is refused in every other environment. | Yes | `api/create-checkout.js`, `webhook.js`, `verify-order.js`, `get-products.js`, `get-product.js` |
| `STRIPE_ADMIN_SECRET_KEY` | Admin product create, edit, archive (restricted key: Products Write, Prices Write) | Yes, if the dashboard manages products | Test-mode restricted key | Live-mode restricted key | Yes | `lib/admin-api.js` |
| `STRIPE_WEBHOOK_SECRET` | Verifies webhook signatures (`whsec_...`) | Yes | The signing secret of the TEST-mode endpoint that points at your Preview | The signing secret of the LIVE endpoint (`https://<your domain>/api/webhook`) | Yes | `api/webhook.js` |
| `SUPABASE_URL` | Server-side Supabase URL | Yes | The staging project | The production project | No (not a secret, but keep it scoped) | `lib/admin-api.js` |
| `SUPABASE_SERVICE_ROLE_KEY` | Server key that bypasses RLS: admin API, order writes, stock reads | Yes | Staging project key | Production project key | Yes, highly | `lib/admin-api.js` |
| `VITE_SUPABASE_URL` | Browser Supabase URL for the dashboard (baked into the bundle at build) | Yes for `/admin` | Staging project | Production project | No (public by design) | `admin/src/lib/supabase.ts` |
| `VITE_SUPABASE_ANON_KEY` | Browser publishable/anon key | Yes for `/admin` | Staging project | Production project | No (public by design) | `admin/src/lib/supabase.ts` |
| `SITE_URL` | Canonical origin (no trailing slash). Used for admin invitation links and the admin same-origin check. | Production: yes | Leave unset. It is ignored in Preview on purpose. | `https://yehonam.com` (or your final domain) | No | `lib/site-url.js`, `lib/admin-api.js` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | Order confirmation email | Yes for email | Optional. Without them Preview sends no email (safe). | Yes | `SMTP_PASS` yes; the rest no | `lib/email.js` |
| `EMAIL_FROM`, `EMAIL_FROM_NAME` | Sender of order emails | Yes for email | Optional | Yes | No | `lib/email.js` |
| `SUPABASE_STORAGE_BUCKET` | Product image bucket name (default `product-images`) | No | Optional | Optional | No | `lib/admin/handlers/product-image.js` |
| `INITIAL_OWNER_EMAIL` | One-time owner bootstrap. Remove after use. | One time only | Only while bootstrapping | Only while bootstrapping | No, but remove it | `scripts/bootstrap-owner.js` |
| `CATALOGUE_DIAGNOSTICS` | Set to `true` to log raw catalogue data | No | Leave unset | Leave unset | No | `api/get-products.js` |
| `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_BRANCH_URL`, `VERCEL_PROJECT_PRODUCTION_URL` | Set automatically by Vercel | Automatic | Automatic | Automatic | No | `lib/stripe-env.js`, `lib/site-url.js`, `api/create-checkout.js` |

Checkout success and cancel URLs: Production always uses `https://yehonam.com` (hard-coded in `api/create-checkout.js`, unchanged by me). Preview uses the deployment's own URL. If you ever change the live domain, that constant needs a code change.

## What the pulled env files suggested (externally unverified)

These came from files `vercel env pull` wrote into your project. They may be stale, and Vercel masks sensitive values, so I could only see variable names. Please check each in the Vercel dashboard.

| Observation | Why it matters |
|---|---|
| Preview scope had no `STRIPE_WEBHOOK_SECRET` | Preview webhooks would answer 500 "not configured", so Preview orders would not be recorded. |
| Preview scope had no `SMTP_*` or `EMAIL_*` | Fine if you want Preview to send no email. |
| Preview scope had no `SITE_URL` | Correct now. It is ignored in Preview. |
| Production scope had no `STRIPE_ADMIN_SECRET_KEY` | Admin product create, edit and archive would answer 503 in Production. |
| Preview and Production Supabase URLs differ | Good. Confirm that Preview points at a staging project and Production at the live one. |
| Local files use the Production Supabase URL | See "Credential exposure". |
| The Stripe key mode (test or live) per scope cannot be seen | Check each scope. The new guard refuses a live key in Preview, so a wrong value shows up as a 503 rather than a charge. |

## Things to set manually, in order

1. Preview scope: `STRIPE_SECRET_KEY` (test), `STRIPE_ADMIN_SECRET_KEY` (test), `STRIPE_WEBHOOK_SECRET` (test endpoint), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (all staging).
2. Production scope: the same list with live and production values, plus `SITE_URL` and the `SMTP_*` and `EMAIL_*` variables.
3. Mark every key and password as Sensitive in Vercel.
4. Redeploy after changing any variable. `VITE_*` values are baked in at build time.
