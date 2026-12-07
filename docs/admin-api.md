# Admin dashboard integration

This document describes the local work on `feature/admin-dashboard-integration`.
Nothing here deploys, applies migrations, writes to Stripe, changes customer
email delivery, sends invitations or creates live accounts.

## Architecture

- One Vercel project and one domain (`https://yehonam.com`).
- The storefront remains static HTML/CSS/JS. No storefront file was changed.
- The dashboard is an isolated Vite/React build under `admin/`, emitted to
  `admin/dist` with base `/admin/dist/`.
- `/admin` and `/admin/*` fall back to `admin/dist/index.html`; hashed assets
  are served directly from `/admin/dist/assets/*`.
- Routing is path-based (`/admin/products`, `/admin/login`,
  `/admin/forgot-password`, `/admin/reset-password`,
  `/admin/accept-invite`).
- Dashboard CSS is scoped under `#admin-root` and `#admin-body`. It uses the
  approved storefront tokens from `css/style.css`; receipt/email colours and
  legacy greens are not used as dashboard brand colours.
- Browser code receives only `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_ANON_KEY`. The service role key is read only by serverless
  functions and the one-time bootstrap script.
- Public registration is disabled. There is no `/api/admin/register` route and
  no client-side signup.

## Roles and authorization

Every `/api/admin/*` request re-verifies the Supabase access token on the
server, then reads the caller's active `admin_profiles` row.

- **Owner**: full dashboard access, administrator invitations, revocation and
  ownership transfer. There is exactly one active owner, enforced by a partial
  unique index and atomic SQL functions.
- **Administrator**: dashboard access for support. Cannot invite, revoke,
  transfer ownership or change roles. The interface hides all owner controls.
- A revoked or inactive profile fails authorization on the next API request;
  hiding UI controls is not the security boundary.
- `accept-invite` is the only privileged-adjacent route that allows a valid
  Supabase session without an existing admin profile. The raw invitation token
  is still checked server-side against a stored SHA-256 hash, intended email,
  status and expiry.

The previous `ADMIN_ALLOWED_EMAILS` allowlist has been removed. Membership is
database-backed and no email address is hardcoded in source.

## Routes

Mutating requests with an `Origin` header must match an allowed origin (`lib/site-url.js`):

- Production: `SITE_URL`, `VERCEL_URL`, `VERCEL_PROJECT_PRODUCTION_URL`.
- Preview: `VERCEL_URL` and `VERCEL_BRANCH_URL` only. `SITE_URL` is ignored so a
  Preview can never accept or send traffic for the live domain.
- Local: `SITE_URL`, `VERCEL_URL`.

| Route | Methods | Access | Source of truth |
|---|---|---|---|
| `/api/admin/session` | GET | Any active administrator | Supabase Auth + `admin_profiles` |
| `/api/admin/products` | GET | Any active administrator | Stripe Products/Prices + `product_metadata` |
| `/api/admin/products` | POST/PATCH/DELETE | Any active administrator | Stripe product/price writes with `STRIPE_ADMIN_SECRET_KEY`, plus Supabase `product_metadata`; 503 if the key is missing or is a live key outside Production |
| `/api/admin/categories` | GET/POST/PATCH/DELETE | Any active administrator | Supabase `categories` |
| `/api/admin/orders` | GET/PATCH | Any active administrator | Supabase `orders` + `order_lines`; fulfilment only |
| `/api/admin/inventory` | POST | Any active administrator | Atomic `adjust_inventory()` |
| `/api/admin/inventory-movements` | GET | Any active administrator | `admin_inventory_movements` |
| `/api/admin/settings` | GET/PATCH | Any active administrator | Supabase `store_settings` |
| `/api/admin/profile` | PATCH | Any active administrator | Own username only |
| `/api/admin/product-image` | POST | Any active administrator | Supabase Storage signed upload URL |
| `/api/admin/administrators` | GET/DELETE | **Owner only** | `admin_profiles` + `revoke_admin_membership()` |
| `/api/admin/invitations` | GET/POST/PATCH | **Owner only** | `admin_invitations` + Supabase Auth |
| `/api/admin/invitations/accept` | POST | Authenticated invitee | Hashed invitation + `accept_admin_invitation()` |
| `/api/admin/ownership` | GET/POST | **Owner only** | `transfer_admin_ownership()` + transfer history |

## Invitation workflow

1. The owner enters an email address and optional expiry (24 hours, 72 hours
   or 7 days; 72 hours by default) in the Administrators page.
2. The server rejects active duplicate memberships and unresolved duplicate
   invitations. It generates a high-entropy token, stores only its SHA-256 hash,
   then asks Supabase Auth to email a secure link server-side.
3. For a new address Supabase uses `inviteUserByEmail`. For an existing Auth
   user (for example after revocation) it uses a passwordless sign-in link with
   `shouldCreateUser: false`, so public signup remains disabled.
4. The invitee opens `/admin/accept-invite?invite=<token>`. The Supabase client
   establishes the session; the accept route verifies email ownership, token
   hash, pending status and expiry before atomically activating the membership.
5. Expired, revoked, reused or wrong-email invitations are rejected. The owner
   can revoke an unresolved invitation or an active administrator at any time.

The service role key and the invitation token are never sent to the browser as
application configuration. The token necessarily appears in the Supabase
redirect URL; only its hash is stored.

## Ownership transfer

The transfer form requires selecting an active administrator and an explicit
confirmation checkbox. The server additionally requires the exact confirmation
phrase, verifies the current caller is the active owner, verifies the recipient
has an active administrator account, and calls `transfer_admin_ownership()`.
That function demotes or deactivates the former owner, promotes the recipient
and writes audit history in one transaction. The former owner is removed unless
the current owner explicitly chooses to retain them as an administrator.

There is no automatic transfer in this development stage.

## Initial owner provisioning

`supabase/migrations/0003_admin_membership.sql` does not create any account.
Initial owner provisioning is a one-time, server-side operation:

1. In Supabase Auth, keep public signups disabled. Create the real developer
   account out of band with a confirmed email address and have it sign in once.
2. Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `INITIAL_OWNER_EMAIL`
   in the trusted local/server environment. No email is hardcoded in the repo.
3. Run `npm run bootstrap:owner`. The script refuses to run if an owner or any
   admin profile already exists, if the email does not match exactly one
   confirmed Auth user, or if the service-role permissions are missing.
4. Verify that exactly one active owner profile exists. Clear
   `INITIAL_OWNER_EMAIL` afterwards.

The same process should be used for staging and production. It never sends an
email or creates a user. Later administrators are invited only through the
owner-controlled dashboard workflow. After client payment, create Georgina's
Auth account out of band, invite it from the dashboard, then perform an
explicit ownership transfer from the owner page.

## Stripe administration design

Product writes are implemented in `lib/admin/handlers/products.js`. The design
they follow:

1. Create a separate restricted key with **Products Write** and **Prices Write**
   scopes only. Do not broaden the existing storefront key.
2. Store it as server-only `STRIPE_ADMIN_SECRET_KEY`.
3. Create/update the Stripe product server-side with metadata mapped to
   Supabase `product_metadata`.
4. Because Stripe `Price.unit_amount` is immutable, a price change requires
   creating a new active one-time USD Price, setting it as the product default,
   then archiving the old Price only after review.
5. Archive products with `active: false`; never permanently delete products.
6. Keep checkout validation unchanged.

Stripe and Supabase cannot be changed in one transaction. If Supabase fails
after Stripe succeeded on create, the new Stripe product is archived again. On
edit, Stripe is updated first, then Supabase.

## Supabase setup required before enabling

1. Create/review the Supabase project and apply
   `0001_admin_schema.sql`, `0002_admin_rls_storage.sql` and
   `0003_admin_membership.sql` in a non-production project first.
2. In Supabase Auth, enable email auth, disable public signups, configure the
   mail provider, and allow these redirect URLs:
   - `https://yehonam.com/admin/reset-password`
   - `https://yehonam.com/admin/accept-invite`
   - Equivalent paths for any Vercel preview URLs that need admin access.
   Supabase silently ignores an unlisted `redirectTo` and falls back to the
   Site URL, so verify both paths in a staging project before sending links.
   The Site URL must be the canonical `https://yehonam.com`.
   Note that the invitation link is sent with `?invite=<token>` already on the
   `redirect_to` value, while the recovery link is sent without a query string
   and receives `?code=<auth code>` only after validation. Confirm the
   allowlist entry matches the invitation URL as sent; if the exact entry is
   rejected, add `https://yehonam.com/admin/accept-invite*` (the token contains
   only `A–Z a–z 0–9 _ -`, none of which are wildcard separators).
3. Configure Supabase Auth's **Email OTP expiration** deliberately. It governs
   invitation, magic-link and recovery links and defaults to one hour; the
   dashboard's longer invitation choices are database expiries and do not
   extend the Supabase link lifetime. Choose an expiration that supports the
   intended invitation window.
4. Configure the Supabase Auth mail provider separately from this application.
   The existing Hostinger SMTP variables are used only by `lib/email.js` for
   customer order confirmations and must remain unchanged. Any Hostinger,
   Resend or other Auth mail provider choice requires explicit approval.
5. Provision the initial owner with `npm run bootstrap:owner` as described
   above. Do not create Georgina's account during development.
6. Set the Vercel variables listed in `.env.example`. Never add the service
   role key as a `VITE_` variable.
7. Verify RLS is enabled on `admin_profiles`, `admin_invitations` and
   `admin_ownership_transfers`, that `admin_profiles` reads are restricted to
   the owner or the caller's own row, and that privileged functions are
   executable only by `service_role`.

Password recovery uses Supabase `resetPasswordForEmail`. There is no custom
reset token flow and no change to Hostinger order email.

## Authentication flow: PKCE with a server-issued invitation callback

The browser client in `admin/src/lib/supabase.ts` runs the **PKCE** flow for
everything this browser starts itself:

- password sign-in (`signInWithPassword`),
- session persistence and automatic token refresh (`persistSession: true`,
  `autoRefreshToken: true`),
- password recovery (`resetPasswordForEmail`, returning to
  `/admin/reset-password?code=…`),
- logout (`signOut()`).

`initialFlowType()` chooses the flow once, from the URL that loaded the page.
It returns `implicit` in exactly two guarded cases:

1. **Server-issued invitation and magic-link emails.** Supabase Auth's
   server-side invitation call deliberately rejects a code challenge, because
   the browser that starts an invitation is never the browser that accepts it,
   so there is no verifier to pair with the auth code. `lib/admin-api.js`
   therefore pins `flowType: 'implicit'` on the service-role client, and
   `/admin/accept-invite?invite=…#access_token=…` is parsed by the Supabase
   client rather than by hand. This is what lets an invitee accept in a browser
   that has never visited the dashboard. The branch also requires the
   `invite` token, so a hand-crafted URL without one stays on PKCE.
2. **A rejected redirect.** Supabase Auth reports failures as an implicit-grant
   error, so the real reason reaches `authCallbackError()` instead of a
   flow-mismatch error. Only mapped codes are shown; `error_description` is
   never echoed back.

Things this changes, and things it does not:

- A recovery link must be opened in the same browser that requested it,
  because the PKCE code verifier lives in that browser's storage. Invitations
  keep working across browsers.
- There is no Supabase dashboard switch for PKCE; the flow is chosen per
  request by the client, so no new project configuration is required beyond the
  redirect allowlist above.
- `experimental.appendPkceFlowIdToRedirects` is intentionally left disabled.
  Supabase Auth validates `redirect_to` including its query string against the
  allowlist, so appending a flow id could stop an exact entry from matching.
  The single stored verifier is sufficient because only one recovery link is
  outstanding at a time.
- Server-side authorization is untouched. Every `/api/admin/*` request still
  verifies the bearer token and re-reads the active `admin_profiles` row and
  role, so a revoked administrator still loses access on the next request, and
  invitation acceptance still matches the session email to the invitation.

## Local commands

```bash
npm install
npm run typecheck
npm run build
npm test
npm run dev         # Vercel dev server on port 3000, for /api/admin/*
npm run dev:admin   # standalone dashboard dev server, proxies /api to port 3000
```

`npm test` includes the existing storefront API/email suite, admin integration
checks and the access/invitation/ownership/palette checks. All tests are
mocked; no credentials are needed.

## Decisions still needed

- Supply the real developer email when initial owner provisioning is approved.
- Confirm Supabase Auth SMTP/redirect settings before sending any invitation.
- Confirm Georgina's real email only after payment and handover is approved.
- Obtain a restricted Stripe admin key with Products Write and Prices Write
  scopes before enabling product CRUD.
- Review and apply the SQL migrations in a controlled project, with explicit
  approval before touching staging or production.
