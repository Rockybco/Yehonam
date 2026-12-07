# Testing Report

Everything below was run in my sandbox on the final code, after a clean install (`rm -rf node_modules admin/dist && npm ci`). Nothing was run against Supabase, Stripe or Vercel, and no browser was used.

## Executed and passed

| Command | Result |
|---|---|
| `npm ci` | Passed, 104 packages, 0 vulnerabilities |
| `npm run typecheck` (`tsc -p admin/tsconfig.json --noEmit`) | Passed, no errors |
| `npm run build` (Vite production build of the admin app) | Passed |
| `npm run check:syntax` (`node --check` on every JS file) | 37 of 37 passed |
| `npm test` | All four suites passed, see below |
| `npm run test:db` (PostgreSQL 16, local stand-in for Supabase) | Passed, see below |
| `npm audit` | 0 vulnerabilities |
| Secret-pattern scan of the source tree and the final ZIP | No secret-like strings found |

`npm test` suites:

| Suite | Before | After |
|---|---|---|
| `tests/yehonam-api-tests.js` (storefront, checkout, webhook, email) | 49 passed | 69 passed, 0 failed |
| `tests/admin-integration-tests.js` (admin API) | 41 passed, 3 failed | 53 passed, 0 failed |
| `tests/admin-access-tests.js` (authorization) | 24 passed | 24 passed |
| `tests/admin-catchall-tests.js` (routing) | 10 passed | 10 passed |

`npm run test:db`:

| Part | Result |
|---|---|
| A. Apply migrations 0001 to 0012 to an empty database | Passed |
| B. Re-apply every migration | Passed |
| C. 51 assertions (slug rules, both membership functions, stock deduction, duplicates, shortfall, refund status, execute permissions, RLS for anon, non-admin and admin) | 51 passed, 0 failed |
| D. Upgrade path: original schema with data, then 0009 to 0012 | Passed |
| E. Concurrency: two simultaneous buyers of the last unit; one webhook delivered three times at once | Passed |

## Failed checks

None remain. Failures I found along the way, all fixed:

- Baseline: 3 failing admin tests (a real rename bug and two stale tests).
- The new slug validation test showed the API silently truncating a 41-character slug. Fixed.
- Three of my own DB test mistakes (a same-statement visibility error and a bad Price ID in the concurrency script). These were test errors, not code errors.

## Executed on the original code first (so the bugs are real, not assumed)

The ambiguous-column failures in `accept_admin_invitation` and `revoke_admin_membership`, the missing `categories.slug`, and the stock staying unchanged after a paid order were each reproduced on the original migrations before I wrote any fix.

## Tests that need external credentials or deployed infrastructure (not executed)

| Area | What is still unverified |
|---|---|
| Stripe test mode | Real checkout, declined card, 3-D Secure, asynchronous payments, webhook retries and duplicate delivery from Stripe itself, refund events from Stripe |
| Stripe 10-line limit | My fix follows Stripe's documented behaviour; it was tested with mocks, not against Stripe |
| Supabase | The real project's schema state, RLS in a Supabase project, Storage policies, Auth redirects, email delivery of invitations |
| Vercel | Build in Vercel, environment scopes, Deployment Protection, rewrites in production, function timeouts |
| Browser | Storefront sold-out display, toast messages, dashboard badge and notice. Only syntax and type checks were run on this code. |
| SMTP | Real email delivery |
| Load | Any behaviour under real traffic |

## How to rerun

```bash
npm ci
npm run typecheck && npm run build && npm run check:syntax && npm test
npm run test:db      # needs local PostgreSQL and a role that can create databases
```
