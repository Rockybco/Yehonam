# Deployment and Testing Guide

Written for someone who knows GitHub and Vercel. Nothing here has been done for you. I had no access to GitHub, Vercel, Supabase or Stripe.

Order of work: database migrations on staging, then GitHub, then Vercel Preview, then Preview testing, then Production.

## Step 0: Know what you are starting from

- Your archive was on branch `feature/admin-dashboard-integration`, last commit `89b38ff`.
- That working tree had uncommitted changes: `api/webhook.js`, `api/create-checkout.js`, `api/get-products.js`, `api/get-product.js`, `lib/email.js`, `scripts/dev-admin.mjs`, migration `0006`, the API tests, `admin/index.html`, `.gitignore`, and an untracked `lib/order-persistence.js`. In other words, order persistence and its tests existed only on your machine, not in any commit.
- The updated ZIP is built on that working tree, not on `89b38ff`. When you copy it in, `git diff` will show your earlier uncommitted work and my changes together. Section 1.3 shows how to separate them.
- The older `yehonam-revert/` folder is not in the new ZIP. It is still in your original archive.
- Many files use Windows line endings (CRLF). I kept each file's own line endings. Use `git diff -w --ignore-space-at-eol` to ignore the noise.

## Step 1: Database first, then GitHub

### 1.1 Staging database
1. In your STAGING Supabase project, run the read-only checks in `04-DATABASE-AND-MIGRATIONS.md`.
2. Apply any missing migrations in order, up to `0012`, from `supabase/migrations/`.
3. Do the slug review from the same document.

### 1.2 Extract and copy into your repository

```bash
unzip YEHONAM_FINAL_UPDATED_CODEBASE.zip -d ~/yehonam-updated
cd <your local clone of the repository>
git status                                   # note anything uncommitted
git checkout feature/admin-dashboard-integration
git checkout -b audit/stabilization          # safety branch
```

Copy the files over your clone without touching `.git`, `node_modules`, env files or `.vercel`:

```bash
# macOS / Linux (no --delete, so nothing is removed)
rsync -av --exclude '.git' --exclude 'node_modules' --exclude '.env*' --exclude '.vercel' \
  ~/yehonam-updated/yehonam-suds/ ./
```
```powershell
# Windows PowerShell (robocopy without /MIR, so nothing is removed)
robocopy "$HOME\yehonam-updated\yehonam-suds" . /E /XD .git node_modules .vercel /XF .env*
```

Then delete the stray backup if it exists in your clone:

```bash
git rm -f package.json.before-vercel-dev-fix.bak 2>/dev/null || rm -f package.json.before-vercel-dev-fix.bak
```

### 1.3 Review the changes

```bash
git status
git diff --stat -w --ignore-space-at-eol
```

Files I created: `lib/inventory.js`, `lib/site-url.js`, `lib/stripe-env.js`, `lib/stripe-session.js`, `scripts/check-syntax.js`, `supabase/migrations/0009` to `0012`, `tests/db/*`, `docs/audit/*`. Files I modified are listed in `02-FINAL-TECHNICAL-REPORT.md`, section D. To see only my changes to a file that you had already modified, compare it against the matching file in your original archive.

### 1.4 Check locally, then push

```bash
npm ci
npm run typecheck && npm run build && npm run check:syntax && npm test
# optional, needs local PostgreSQL:  npm run test:db
git add -A
git status                                   # confirm no .env files or .vercel appear
git commit -m "Stabilize checkout, inventory, refunds and environment isolation"
git push -u origin audit/stabilization
```

Push to a branch, not to `main`. Pushing a branch should create a Vercel Preview deployment. Do not merge to `main` (which I assume is your Production branch; confirm in Vercel) until Preview testing passes.

## Step 2: Vercel Preview

1. Set the Preview-scope variables from `05-ENVIRONMENT-GUIDE.md`. Test-mode Stripe keys and staging Supabase values only.
2. Redeploy the branch if you changed variables after the first build.
3. Open the deployment, then Logs. Look for:
   - `[stripe-env] A live Stripe key is configured for the "preview" environment`. If you see it, a live key is in the Preview scope. Fix it. The site will answer 503 until you do.
   - `Checkout stock check skipped: SUPABASE_URL ...`. Supabase variables are missing in this scope.
   - Webhook lines starting `[stripe]`.
4. Prove Preview is in test mode:
   - Start a checkout. Stripe's page must show the test-mode banner.
   - In the Stripe dashboard with Test mode on, the Checkout Session appears. It must not appear with Test mode off.
5. Prove Preview cannot touch Production data:
   - Compare `SUPABASE_URL` in the Preview scope and the Production scope in Vercel. The project references must differ.
   - After a test order, confirm it appears in the staging project's `orders` table and not in the production project's.
6. Stripe webhook for Preview (test mode): create a test-mode endpoint for `https://<your branch alias>/api/webhook` with these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `payment_intent.payment_failed`, `charge.refunded`. Put its signing secret in `STRIPE_WEBHOOK_SECRET` (Preview). If Vercel Deployment Protection is on for Preview, Stripe will be blocked. Vercel documents a Protection Bypass for Automation secret that can be sent as a query parameter or header; check Vercel's current documentation for exact usage. A simpler alternative while testing is the Stripe CLI: `stripe listen --forward-to localhost:3000/api/webhook` with `npm run dev:api`, using the secret the CLI prints.
7. Supabase Auth for Preview invitations: add your Preview URL pattern to the staging project's Auth redirect allowlist, or invitation links will be rejected by Supabase.

## Step 3: Preview testing checklist

Use Stripe test cards: `4242 4242 4242 4242` succeeds, `4000 0000 0000 0002` is declined, `4000 0025 0000 3155` asks for authentication. Any future expiry and any CVC.

### Customer experience

| # | Test | Expected |
|---|---|---|
| C1 | Open shop and a product page | Products, prices and images load. In-stock products show Add to Cart. |
| C2 | Add two products, change quantities in the cart | Totals update. Quantities above 10 per line are refused. |
| C3 | Complete checkout with `4242...` | Redirect to Stripe, pay, return to the confirmation page showing the order and every line. |
| C4 | Refresh the confirmation page several times | Same confirmation, no second order in the dashboard. |
| C5 | Check out and use `4000 0000 0000 0002` | Card declined on Stripe's page, no order appears. |
| C6 | Open checkout, then cancel | Return to the cart with items intact; no order. |
| C7 | Set a product's stock to 2 in the dashboard, add 3 to the cart, check out | Message "Only 2 of ... left. Please update your cart." No Stripe session is created. |
| C8 | Set a product's stock to 0, wait about a minute (catalogue cache), reload | Card and product page show Sold Out, buttons disabled. Direct checkout with that item is refused. |
| C9 | Receipt email (only if SMTP is set in Preview) | One email per order, even after the webhook is re-sent. |
| C10 | Check out with a promotion code, if you have one in Stripe test mode | Dashboard shows the discounted total, not the line sum. |

### Administrative experience

| # | Test | Expected |
|---|---|---|
| A1 | Log in and out | Works. After logout `/api/admin/session` answers 401. |
| A2 | Invite a second administrator (Preview) | Email link points at the Preview URL, not Production. Accepting works. |
| A3 | As owner, revoke that administrator | Their next request fails with 403. |
| A4 | A non-admin account signs in | No dashboard access. |
| A5 | Create a category with a slug | Created. A slug with spaces or capitals is rejected. |
| A6 | Create a product with price, stock, image | Appears in Stripe (test) and on the storefront. |
| A7 | Rename a product | The new name appears on the storefront (this was broken before). |
| A8 | Change a product's price | New default price in Stripe, old one archived. |
| A9 | Adjust stock up, then down; try to go below zero | History rows appear. Going below zero is refused with a clear message. |
| A10 | Orders page | Paid orders show with correct charged totals, payment status and fulfilment status. |
| A11 | Change fulfilment status | Saved. Payment status unchanged. |
| A12 | Stop one data source (for example block `/api/admin/orders` in dev tools) | The rest of the dashboard still loads and shows an error for that part only. |

### Backend and data

| # | Test | Expected |
|---|---|---|
| B1 | After a test order, open the staging `orders` and `order_lines` tables | One order, correct lines, totals and shipping address. |
| B2 | Check `product_metadata.stock` and `inventory_movements` | Stock dropped by exactly the quantity bought. One `payment_deduction` row names the order. |
| B3 | In Stripe, Developers, Webhooks, resend the `checkout.session.completed` event | Webhook answers 200. No second order, no second deduction, no second email. |
| B4 | Place an order with more than 10 distinct products in the cart (up to 20 are allowed) | Confirmation page and `order_lines` show every line. |
| B5 | Refund the payment fully in Stripe test mode | Within seconds the order shows Refunded. Stock does not change. |
| B6 | Partially refund another payment | Order stays Paid. |
| B7 | Oversell test: with stock 1, open checkout in two browsers for that product, pay in both | Both orders succeed. Stock is 0. The second order shows "Stock short by 1" in the dashboard. This is the documented limit of having no reservation. |
| B8 | Vercel Logs during all of the above | No unexpected errors. No `[catalogue-diag]` lines. |

## Step 4: Production preparation

Do all of these before the first Production deploy.

1. Backup: take a Production Supabase backup. Note your plan's recovery options.
2. Migrations: run the read-only checks, then apply `0001` to `0012` as needed (see `04-DATABASE-AND-MIGRATIONS.md`). Do the slug review. Do a stock count and set real stock levels.
3. Variables: Production scope has live `STRIPE_SECRET_KEY`, live `STRIPE_ADMIN_SECRET_KEY`, the live webhook's `STRIPE_WEBHOOK_SECRET`, production `SUPABASE_*` and `VITE_SUPABASE_*`, `SITE_URL`, and the `SMTP_*` and `EMAIL_*` values. All keys and passwords marked Sensitive.
4. Stripe live: create the live webhook endpoint `https://<your domain>/api/webhook` with the four events from Step 2. Confirm that the live products and prices exist and that the product `category` metadata matches your category slugs.
5. Domain: confirm DNS and that the site is served on the domain in `SITE_URL`. Checkout in Production always returns to `https://yehonam.com`; if your final domain differs, that needs a code change first.
6. Supabase Auth: add the production domain to the redirect allowlist, keep public sign-ups off, confirm the owner account exists.
7. Deployment Protection: confirm Production is not behind Vercel Authentication, or the webhook will be blocked.

## Step 5: Production deployment

1. Confirm every Preview test above passed on the exact commit you are about to ship.
2. Merge `audit/stabilization` into your Production branch (through a pull request so you can read the final diff).
3. Watch the Production build. If it fails, do not change variables in a hurry; read the log.
4. When the deployment is ready, run Step 6 immediately.
5. Rollback: in Vercel, Deployments, promote the previous deployment. Database migrations are additive; they do not need rolling back for the older code to keep working, with one exception: the older webhook will not deduct stock.

## Step 6: Post-deployment testing

### Safe smoke tests (no money moves)

| # | Test | Expected |
|---|---|---|
| P1 | Open the home page, shop, a product page | All load. Prices and stock status are right. |
| P2 | Vercel Logs | No `[stripe-env]` error, no `Checkout stock check skipped`, no database errors. |
| P3 | Stripe, Developers, Webhooks, live endpoint | Endpoint is enabled and shows recent successful deliveries after step P7. |
| P4 | Admin login (`/admin`) as the owner | Dashboard loads: products, categories, orders, inventory. |
| P5 | Open Orders | Existing orders display with correct totals. |
| P6 | Try to check out a sold-out item | Refused with a clear message. No session created. |

### Tests that create a real financial transaction

These charge a real card. Do them once, with a small order, and only when you are ready.

| # | Test | Expected |
|---|---|---|
| P7 | Buy one low-priced item with your own card | Order confirmation shown, order appears in the dashboard, stock drops by 1, receipt email arrives once. |
| P8 | Refund that payment fully in Stripe | Order shows Refunded. Restock manually (stock does not return by itself). |

Stripe's handling of processing fees on refunded payments is set by Stripe; check their current policy before you run P7 and P8.
