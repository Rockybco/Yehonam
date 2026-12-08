# Final Technical Report

Companion documents: `01` assessment and PRD, `03` change register, `04` database, `05` environment, `06` deployment and testing, `07` owner handover, `08` testing report.

Evidence labels: code-confirmed, locally verified, externally unverified, potential.

## A. Executive summary

### Condition before the work

The application had a sound payment core. Checkout verifies prices on the server, the webhook verifies Stripe signatures on the raw body, orders are written idempotently, admin authorization is re-checked on every request, and RLS is enabled everywhere. The build and dependency audit were clean.

Around that core, five gaps would have caused real business problems on the first busy day:

1. Inventory was not connected to sales. Paid orders never reduced stock, checkout ignored stock, and the storefront had no sold-out state.
2. Two database functions were broken (invitation acceptance and admin revocation), and the code needed a `categories.slug` column that no migration created.
3. Renaming a product in the dashboard never reached Stripe.
4. Nothing prevented a live Stripe key from being used in Preview or on a laptop.
5. Refunds, orders with more than 10 lines, and discounted totals were handled incorrectly or not at all.

The archive also contained real credential files, and local development appeared to point at the Production database.

### Major improvements implemented

- Four additive migrations (0009 to 0012): slug column, membership function fix, atomic idempotent stock deduction with audit trail and shortfall flagging, refund status.
- Checkout refuses sold-out and over-stock carts; the catalogue shows stock status without exposing counts.
- A live Stripe key is refused in every environment except Production.
- Admin invitations and origin checks are separated per environment.
- Product rename restored; all line items loaded; full refunds mark orders Refunded; dashboard totals show what was charged; shortfalls are flagged.
- Diagnostics off by default; stale tests fixed; 20 + 9 new Node tests; a PostgreSQL suite with 51 assertions, an upgrade-path test and two concurrency tests.

### Final technical condition

Locally verified: clean install, typecheck, build, syntax check, 156 Node tests, the PostgreSQL suite, and 0 known dependency vulnerabilities. Not verified: anything involving your real Supabase, Stripe or Vercel, and any browser behaviour.

### Remaining limitations

- No stock reservation: two simultaneous buyers of the last unit can both pay. The database detects and flags it; the owner resolves it.
- Refunds do not restock. That is a business decision.
- Stock for orders placed before migration 0011 must be reconciled by hand.
- Credential rotation and all external configuration are yours to do (sections H and I).

## B. Original vs updated system

| Subsystem | Before | After |
|---|---|---|
| Storefront | No sold-out state; generic checkout error | Sold Out on cards and product pages, low-stock note, readable checkout errors, in-stock filter excludes sold-out items |
| Admin dashboard | Totals from line prices; no oversell signal | Totals from the charged amount; "Stock short by N" badge and notice |
| Authentication and authorization | Invitation accept and revoke broken in SQL | Both work; permissions tested for anon, non-admin, admin, owner |
| Backend APIs | No stock check; 10-line limit; rename lost; diagnostics always on; check violations returned 500 | Stock check (409 or 503), all lines loaded, rename restored, diagnostics opt-in, 409 for rule violations, slugs over 40 characters rejected |
| Stripe | No key-mode guard; refunds logged only | Live key refused outside Production; full refund marks order Refunded |
| Supabase | Missing column; broken functions; stock disconnected | Four migrations, tested on empty and upgraded databases |
| Inventory | Manual only | Automatic deduction per order with history; never negative; shortfall flagged |
| Order management | One order per Checkout Session, idempotent | Same, plus deduction, refund status, charged totals |
| Vercel configuration | `vercel.json` unchanged (no problem found) | Unchanged. Environment variables documented per scope |
| Preview and Production isolation | Relied on correct variables only | Live key refused in Preview, `SITE_URL` ignored in Preview, invitations use the Preview URL |
| Security | Credentials in the archive | Not in the deliverable; rotation steps documented |
| Performance | Diagnostics logged 200 products per request | Off by default |
| Error handling | Generic toasts and 500s | Specific messages and statuses |
| Maintainability | Stale docs and tests; stray backup file | Corrected docs and tests; `.gitignore` hardened; syntax check script |

## D. New, modified, removed and renamed files

### New files

| File | Why |
|---|---|
| `supabase/migrations/0009_categories_slug.sql` | Missing column |
| `supabase/migrations/0010_fix_membership_function_ambiguity.sql` | Broken SQL functions |
| `supabase/migrations/0011_order_inventory_deduction.sql` | Stock deduction |
| `supabase/migrations/0012_order_refund_status.sql` | Refund status |
| `lib/inventory.js` | Stock reads for catalogue and checkout |
| `lib/stripe-env.js` | Live-key guard |
| `lib/stripe-session.js` | Load all line items |
| `lib/site-url.js` | Per-environment admin origins |
| `scripts/check-syntax.js` | Lint substitute |
| `tests/db/run.sh`, `supabase-stub.sql`, `helpers.sql`, `assertions.sql` | PostgreSQL test suite |
| `docs/audit/*` | These documents |

### Modified files

`.env.example`, `.gitignore`, `README.md`, `package.json`, `docs/admin-api.md`, `api/create-checkout.js`, `api/get-product.js`, `api/get-products.js`, `api/verify-order.js`, `api/webhook.js`, `lib/admin-api.js`, `lib/order-persistence.js`, `lib/admin/handlers/categories.js`, `lib/admin/handlers/orders.js`, `lib/admin/handlers/products.js`, `js/cart.js`, `js/shop.js`, `admin/src/data/types.ts`, `admin/src/pages/Orders.tsx`, `admin/src/utils.ts`, `tests/yehonam-api-tests.js`, `tests/admin-integration-tests.js`.

### Removed from the deliverable

| Item | Why |
|---|---|
| `package.json.before-vercel-dev-fix.bak` | Stray backup |
| `.env.local`, `.env.preview.local`, `.env.production.local`, `admin/.env.local`, `.vercel/` | Real credentials and link metadata must not travel in a ZIP |
| `.git/` | Excluded as instructed; your repository keeps its own history |
| `node_modules/`, `admin/dist/` | Rebuilt by `npm ci` and the build |
| `yehonam-revert/` | Older storefront-only checkout; not part of the application. Still in your original ZIP. |

### Renamed files

None.

## H. Remaining issues

| # | Issue | Why unresolved | Needs | Blocks Preview testing | Blocks Production |
|---|---|---|---|---|---|
| 1 | Credential exposure and Production-pointing local env | I cannot rotate keys or see Supabase | You: rotate if the ZIP left your control; point local at staging | No | Recommended before |
| 2 | Which migrations are applied where | No database access | You: run the checks in `04`, apply to staging then Production | Yes, until staging has 0001 to 0012 | Yes |
| 3 | Vercel variables per scope (see `05`) | No Vercel access | You | Yes: Preview needs `STRIPE_WEBHOOK_SECRET` for orders to record | Yes |
| 4 | Stripe key modes, webhook endpoints and events (incl. `charge.refunded`) | No Stripe access | You | Yes for refund tests | Yes |
| 5 | Preview webhook delivery vs Deployment Protection | Vercel setting | You (bypass secret, or Stripe CLI) | Yes for webhook tests | No |
| 6 | Supabase Auth redirect allowlist for Preview and Production | No Supabase access | You | Only for invitation tests | Yes |
| 7 | Stock for orders before 0011 | Cannot know real counts | Owner: physical count | No | Yes |
| 8 | Browser check of the storefront and dashboard changes | No browser | You: Step 3 checklist | No (it is the test) | Yes |
| 9 | No stock reservation (T19) | Design choice outside scope | Optional future work: reserve at checkout, release on session expiry | No | No |
| 10 | Refund restock policy | Business decision | Owner | No | No |
| 11 | Orders list capped at 200 rows (T20) | Needs pagination UI | Future | No | No |
| 12 | Invitation expiry depends on matching clocks (T21, potential) | Low likelihood | Future: set expiry in the database | No | No |
| 13 | No rate limiting; no Content-Security-Policy (T22) | Platform or larger change | Consider Vercel WAF rules | No | Judgment call |
| 14 | `verify-order` returns buyer name, email and address to anyone with the session ID | By design, unguessable ID, but it appears in URLs | Future: trim fields or require a signed token | No | Judgment call |
| 15 | Dashboard replaces loaded data with empty lists if a refresh fails (T23) | Minor | Future | No | No |
| 16 | Replaced product images are not deleted from Storage | Not touched | Future clean-up job | No | No |
| 17 | Production checkout return URL is hard-coded to `https://yehonam.com` | Existing deliberate design | Code change if the domain changes | No | Only if the domain differs |
| 18 | Production could silently run on a Stripe test key | Allowed deliberately so staged launches work; a warning is logged | Check the Production key mode | No | Yes: verify it |

## I. Final deployment readiness

| Stage | Verdict | Notes |
|---|---|---|
| 1. Ready for GitHub upload | **Yes** | No secrets in the ZIP; typecheck, build, syntax and all tests pass locally. Review the diff as described in the guide. Remember your last commit lacks the earlier order-persistence work. |
| 2. Ready for Vercel Preview deployment | **Yes, once staging is prepared** | Apply migrations to staging and set the Preview variables first. The Vite build passed locally; it has not run on Vercel. |
| 3. Ready for Preview testing | **Conditional** | Needs the Preview webhook secret and delivery route (items 3 to 5 above). The checklist is in `06`. |
| 4. Ready for Production deployment | **No** | Preview testing, Production migrations, live Stripe and webhook configuration, stock count, credential decision and verification of the Production key mode are all outstanding. |
| 5. Ready for business-owner handover | **No** | Follows Production. Checklist in `07`. |
