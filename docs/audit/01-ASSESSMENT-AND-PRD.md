# Yehonam Suds: Technical Assessment, PRD and Roadmap

Written before any code was changed. Status of each task is updated in `03-CHANGE-REGISTER.md`.

Evidence labels used everywhere in these documents:

- **Code-confirmed**: directly visible in the uploaded source.
- **Locally verified**: confirmed by running a command or test in the sandbox.
- **Externally unverified**: needs GitHub, Vercel, Supabase or Stripe access.
- **Potential**: suspected, needs more investigation.

Scope of what I inspected: the whole ZIP. It contains two folders. `yehonam-suds/` is the current application (storefront, React admin dashboard, 6 Vercel functions, 8 migrations, 4 test files). `yehonam-revert/` is an older storefront-only checkout (no admin, no Supabase) that matches the `hotfix/revert-diagnostics` branch. Work targets `yehonam-suds/` only.

---

## A. Current system assessment

### A1. How the system is wired (code-confirmed)

- Storefront: static HTML/CSS/JS pages. Products come from Stripe through `/api/get-products` and `/api/get-product`. The cart lives in browser `localStorage`. Checkout posts only Price IDs and quantities to `/api/create-checkout`.
- Admin: Vite + React app built to `admin/dist`, served at `/admin`. It calls one serverless function (`/api/admin`) that dispatches to 13 handler modules. Every handler re-authorizes the Supabase access token against `admin_profiles`.
- Data split: Stripe owns products, prices and payments. Supabase owns categories, stock levels, stock history, orders, admin membership and settings.
- Orders: created only by the Stripe webhook, keyed by Checkout Session ID, through a Postgres function. Duplicate deliveries are harmless.
- Preview and Production are meant to differ by Vercel environment variable scope.

### A2. What works (verified)

| Item | Evidence |
|---|---|
| Server-side price verification at checkout (client sends Price IDs only, server re-reads Stripe) | Code-confirmed, 49 passing storefront tests |
| Webhook signature verification on the raw body | Code-confirmed, tested |
| Order persistence is idempotent (second delivery inserts nothing) | Locally verified in real Postgres 16 |
| Negative stock is blocked in `adjust_inventory` | Locally verified |
| RLS enabled on every table; browser has no write path | Code-confirmed in migrations |
| Admin authorization re-checked on every request, revoked admins lose access next request | Code-confirmed, tested |
| Same-origin check on all admin writes | Code-confirmed, tested |
| Preview checkout redirects to the Preview deployment, not Production | Code-confirmed |
| `npm ci`, typecheck, build, `npm audit` (0 vulnerabilities) | Locally verified |
| Existing suites: 49 + 24 + 10 pass; 41 of 44 pass in the admin integration suite | Locally verified |

### A3. Confirmed problems

| # | Problem | Evidence |
|---|---|---|
| 1 | The code reads and writes `categories.slug`, but no migration creates that column. Category listing, category creation, product creation and product edit all break on a database built from the repo's migrations. | Code-confirmed and locally verified (column list from real Postgres has no `slug`) |
| 2 | `accept_admin_invitation` and `revoke_admin_membership` fail at runtime with `column reference "user_id" is ambiguous`. The same class of bug was already fixed once for `bootstrap_initial_owner` (migration 0008). Invitations cannot be accepted and admins cannot be revoked. | Locally verified. The Node tests mock these RPCs, so they never saw it. |
| 3 | Inventory is disconnected from sales. The webhook does not deduct stock, checkout does not check stock, the catalogue API never reads stock, and the storefront has no sold-out state. The schema even defines `payment_deduction` and `refund_restock` movement types that nothing writes. | Code-confirmed. Locally verified: stock stayed at 3 after a 2-unit paid order. |
| 4 | Renaming a product in the admin updates Supabase but never reaches Stripe, so the storefront keeps the old name. Commit `89b38ff` deleted `name: input.name` from the update call. | Code-confirmed, and one baseline test fails because of it |
| 5 | Webhook order persistence reads `session.line_items` expanded from a Checkout Session. Stripe returns at most 10 lines that way, but checkout allows 20 lines. Lines 11 to 20 would be silently dropped from the order, the receipt and (once added) stock deduction. | Code-confirmed against checkout limits. Stripe's 10-line default is documented behaviour; not reproduced against live Stripe. |
| 6 | Refunds are only logged. An order refunded in Stripe stays "Paid" in the dashboard. | Code-confirmed |
| 7 | Admin totals and revenue are computed from line prices, not the amount charged. Checkout has promotion codes enabled, so discounted orders show a higher total than the customer paid. | Code-confirmed |
| 8 | Catalogue diagnostics are hard-coded on (`CATALOGUE_DIAGNOSTICS_ENABLED = true`). They log up to 200 raw products and prices on every uncached request. The commit that added them calls them temporary. | Code-confirmed |
| 9 | Nothing stops a Preview or local environment from being configured with a live Stripe key. | Code-confirmed (no guard) |
| 10 | Admin invitations and the admin same-origin check depend on `SITE_URL`. The pulled Preview env file has no `SITE_URL`, so invitations return 503 in Preview. If someone sets `SITE_URL` to the Production domain in Preview, invitation links would send people to Production. | Code-confirmed. Preview env contents are externally unverified. |
| 11 | Three baseline tests fail: two are stale after the slug change, one catches finding 4. | Locally verified |
| 12 | The ZIP contains real credential files: `.env.local` (a service-role key and a Vercel OIDC token), `.env.preview.local`, `.env.production.local`, `admin/.env.local`. None were ever committed to git (checked history), but they are in the archive. | Code-confirmed (values never printed) |
| 13 | `.env.local` and `admin/.env.local` carry the same Supabase project URL as the Production-scoped env file. Preview uses a different project. Local development therefore appears to run against the Production database. | Code-confirmed by comparing hashes of the values. Which project is "staging" is externally unverified. |

### A4. Partially implemented

- Product images: upload works through signed URLs, but a replaced image is never deleted from Storage (orphans accumulate).
- Refunds and restocking: schema anticipates them, nothing implements them.
- Orders list: capped at 200 rows with no pagination.
- Stock tracking: only products that have a `product_metadata` row are tracked. Products created directly in Stripe are not.

### A5. Potential issues (not changed unless stated later)

- Invitation expiry is computed on the Vercel clock but constrained by the database clock (`expires_at <= created_at + 15 minutes`). A few seconds of clock skew could make an insert fail.
- No rate limiting on any endpoint.
- No Content-Security-Policy header (pages use inline scripts, so adding one is a larger change).
- `verify-order` returns the buyer's name, email and address to anyone who holds the Checkout Session ID. The ID is unguessable, but it appears in the URL and browser history.
- Admin dashboard replaces already-loaded data with empty lists if a refresh request fails.
- Two simultaneous buyers can both pass the stock check for the last unit. Without stock reservation this window cannot be fully closed (see E).

### A6. What cannot be verified from the ZIP

- Which Supabase project each environment uses, and whether any migration has been applied to it. Migration headers say "do not run against production yet" and 0006 says "staging only", so the production database may be behind.
- Whether the staging database got a manual `slug` column.
- Vercel variable scopes. The pulled env files mask sensitive values, so they show names only. Preview has no `STRIPE_WEBHOOK_SECRET`, `SITE_URL`, SMTP or `EMAIL_*`. Production has no `STRIPE_ADMIN_SECRET_KEY`. These lists may be stale.
- Stripe key modes (test or live), webhook endpoints and subscribed events, account API version.
- Vercel Deployment Protection settings, domains, DNS, branch settings.
- Supabase Auth settings: redirect URL allowlist, email templates, confirmed users, public signup.
- Supabase backups and point-in-time recovery.
- SMTP deliverability.

---

## B. Required improvements by subsystem

| Subsystem | Required work (task IDs below) |
|---|---|
| 1. Storefront | Sold-out state, stock-aware add to cart, readable checkout errors (T04, T15) |
| 2. Admin dashboard | Correct order totals, stock shortfall flag (T12, T16) |
| 3. Auth and authorization | Fix invitation accept and revoke functions (T02) |
| 4. Backend APIs | Stock check at checkout, stock status in catalogue, name regression, line-item pagination, error mapping (T04, T07, T08, T14) |
| 5. Stripe | Key-mode guard, refund handling, full line items (T05, T08, T09) |
| 6. Supabase and migrations | Slug column, function fixes, deduction and refund functions (T01, T02, T03, T09) |
| 7. Inventory | Atomic idempotent deduction with audit trail (T03) |
| 8. Orders | Refunded status, shortfall flag, charged totals (T09, T12, T16) |
| 9. Vercel configuration | Document required variables and scopes; no routing change needed (T17) |
| 10. Preview and Production isolation | Key-mode guard, SITE_URL handling, credential hygiene (T05, T06, T10) |
| 11. Security | Credential exposure, key guard (T05, T06) |
| 12. Performance | Diagnostics off by default (T11) |
| 13. Error handling | 409 for stock conflicts, readable checkout errors (T14, T15) |
| 14. Maintainability | Repo hygiene, stale tests, docs (T13, T17, T18) |

---

## C. Priority classification and task list

P0 critical, P1 essential, P2 important, P3 optional.

| ID | Pri | Subsystem | Problem | Why | Likely files | Expected outcome | Depends on | Verification |
|---|---|---|---|---|---|---|---|---|
| T01 | P0 | Supabase | `categories.slug` missing from schema | Code needs it; categories and products break | new migration 0009 | Column exists, unique, backfilled from name | none | Apply on fresh and on populated scratch DB in Postgres 16; slug rules enforced |
| T02 | P0 | Auth / Supabase | Ambiguous column in two SQL functions | Invitations and revocation fail | new migration 0010 | Both functions run | none | Execute both against real Postgres, including the failure paths |
| T03 | P0 | Inventory / Orders | Paid orders never change stock | Overselling, wrong stock | new migration 0011, `lib/order-persistence.js`, `api/webhook.js` | Stock drops once per order, history row per product, shortfall recorded instead of failing the webhook | T01 | SQL tests: single, duplicate, multi-line, shortfall, untracked, concurrency |
| T04 | P0 | Storefront / Checkout | Checkout ignores stock; catalogue hides it | Customers can pay for items that do not exist | new `lib/inventory.js`, `api/create-checkout.js`, `api/get-products.js`, `api/get-product.js`, `js/shop.js` | Out of stock cannot be added or checked out; server rejects with 409 | T03 | Unit tests with mocked Supabase and Stripe; JS syntax and logic checks |
| T05 | P0 | Stripe / Env | No guard against live key outside Production | Real charges from Preview or laptops | new `lib/stripe-env.js`; 6 files that create Stripe clients | Live key refused in Preview and local | none | Unit tests for each environment |
| T06 | P0 | Security | Credentials in archive; local env points at Production Supabase | Key exposure and accidental production writes | `.gitignore`, docs, packaging | Secrets excluded from deliverable; rotation steps documented | none | ZIP scan for secrets; manual owner steps |
| T07 | P1 | Admin products | Product name never sent to Stripe on edit | Storefront shows stale names | `lib/admin/handlers/products.js` | Rename reaches Stripe | none | Baseline failing test passes |
| T08 | P1 | Stripe | Webhook sees only 10 line items | Lost order lines and stock deductions | `api/webhook.js`, `api/verify-order.js` | All lines persisted | none | Unit test with 12 lines and `has_more` |
| T09 | P1 | Stripe / Orders | Refunds only logged | Dashboard shows refunded orders as Paid | migration 0012, `api/webhook.js` | Full refund sets order to Refunded; partial refund logged only | T03 | SQL and webhook tests |
| T10 | P1 | Env isolation | Admin invite redirect and origin check depend on one `SITE_URL` | Invites broken or pointing to Production from Preview | new `lib/site-url.js`, `lib/admin-api.js` | Preview uses its own origin; Production uses `SITE_URL` | none | Unit tests per environment |
| T11 | P1 | Performance | Diagnostics always on | Log noise and cost | `api/get-products.js` | Off unless `CATALOGUE_DIAGNOSTICS=true` | none | Test: no diagnostic output by default |
| T12 | P1 | Admin / Orders | Totals ignore discounts | Wrong revenue | `lib/admin/handlers/orders.js`, `admin/src/utils.ts`, `admin/src/data/types.ts` | Dashboard shows amount charged | none | Test and typecheck |
| T13 | P1 | Tests | Stale tests; no DB-level tests | False confidence | `tests/*`, new `tests/db/*` | All suites green; DB functions covered | all | `npm test` and DB run |
| T14 | P2 | Backend | Stock-conflict error becomes generic 500; messy object spread | Poor error text; hard to read | `lib/admin-api.js`, `products.js` | 409 with clear message | none | Unit test |
| T15 | P2 | Storefront | Server's checkout error text is discarded | Customer cannot tell why checkout failed | `js/shop.js` | Message shown for client-correctable errors | T04 | Logic check |
| T16 | P2 | Admin | Shortfall invisible | Owner must know to restock or refund | orders handler, Orders.tsx | Warning badge on affected orders | T03 | Typecheck, build |
| T17 | P2 | Docs | Docs and `.env.example` out of date | Setup mistakes | README, `.env.example`, `docs/*` | Accurate guides | all | Review |
| T18 | P2 | Repo | `.bak` file, stale build output, nested older checkout | Confusing repo | packaging | Clean deliverable | none | File listing |
| T19 | P3 | Inventory | No stock reservation | Small oversell window remains | not implemented | Documented | T03, T04 | n/a |
| T20 | P3 | Orders | 200-row cap, no pagination | Large stores | not implemented | Documented | none | n/a |
| T21 | P3 | Auth | Invite expiry clock-skew margin | Rare insert failure | not implemented | Documented | none | n/a |
| T22 | P3 | Security | No rate limiting; no CSP | Abuse protection | not implemented | Documented | none | n/a |
| T23 | P3 | Admin | Data wiped on refresh failure | Minor UX | not implemented | Documented | none | n/a |

---

## D. Implementation sequence

1. Database first, because code depends on it: T01, T02, T03 (SQL), T09 (SQL).
2. Shared libraries: T05 (`stripe-env`), T10 (`site-url`), T04 (`inventory`).
3. Backend: T03 (persistence and webhook), T08, T09, T04 (checkout and catalogue), T07, T10, T11, T12, T14.
4. Frontend: T15, T04 (storefront), T16, T12 (admin).
5. Tests: T13 (fix stale, add new, add Postgres suite).
6. Documentation, packaging, handover: T06, T17, T18.

## E. Scope protection

| Category | Items |
|---|---|
| Necessary bug fixes | T01, T02, T07, T08, T11, T12, T14 |
| Necessary security or environment improvements | T05, T06, T10 |
| Necessary architectural corrections | T03, T04, T09 (connect stock and refunds to the payment flow using the existing tables and the existing "database function plus webhook" pattern) |
| Optional enhancements | T15, T16, T17, T18 (small, low risk) |
| Deliberately not done (unnecessary rewrite or business decision) | Stock reservation (T19), pagination (T20), CSP and rate limiting (T22), automatic restock on refund, replacing the vanilla storefront, moving off Stripe-as-catalogue, changing the admin architecture |

Business decisions I will not make for the owner: whether a refund returns stock (it depends on whether the goods come back), and what to do with an order that sold beyond available stock (refund, backorder or restock). The system records both situations and flags them; the owner decides.
