# Business Owner Handover Checklist

The business owner should end up controlling every account that runs the shop. Your personal developer accounts should not remain the permanent owners of business resources. I could not see any of these accounts, so every line is something for you to check and do.

## Accounts and ownership

| Resource | What the owner must hold | Check |
|---|---|---|
| Stripe account | Owner login with two-step verification on. Business details and payout bank account in the owner's name. | You appear only as a team member with the access you need, or not at all. |
| Stripe API keys | Live keys exist in Vercel only. Restricted keys have only the scopes listed in `05-ENVIRONMENT-GUIDE.md`. | No live key is stored in email, chat or a file. Consider rolling the live keys at handover so only Vercel holds the current ones. |
| Supabase project (Production) | Organization owned by the owner's email. | Owner can open the dashboard, see backups and reset the database password. |
| Vercel project | Team or project owned by the owner (or a team the owner controls). Domain attached there. | Owner can see deployments and environment variables. |
| GitHub repository | Repository in the owner's account or organization. | Owner is admin. Branch protection on the Production branch is recommended. |
| Domain and DNS | Registrar account in the owner's name. | Owner can renew and change DNS. |
| Business email (SMTP) | The mail account used by `SMTP_USER` belongs to the owner. | Password known to the owner and stored in Vercel only. |

## Dashboard access

1. The platform owner account in the dashboard is the owner's email, not yours. Use the ownership transfer in the dashboard (owner-only) and confirm the new owner can sign in.
2. Remove your own administrator access when handover is complete, or keep it only if the owner agrees.
3. Confirm public sign-ups are off in Supabase Auth.
4. Remove `INITIAL_OWNER_EMAIL` from Vercel after bootstrapping.

## Verification the owner can do alone

- The live site loads and products show correct names, prices and stock.
- The owner can log in to `/admin`, see orders and adjust stock.
- A test order (small, real) appears in the dashboard and in Stripe, and stock dropped by one.

## Documents to hand over

- This `docs/audit/` folder, especially `05-ENVIRONMENT-GUIDE.md`, `04-DATABASE-AND-MIGRATIONS.md` and `06-DEPLOYMENT-AND-TESTING-GUIDE.md`.
- A list of every variable in Vercel (names only) and where each value comes from.
- The recovery notes below.

## Backup and recovery (to confirm with the owner)

- Supabase: which plan, whether daily backups or point-in-time recovery are on, and who can restore. I cannot see this.
- Stripe is the source of truth for products, prices and payments. Supabase is the source of truth for stock, orders and admin access. Losing Supabase loses stock history and order records, which the Stripe dashboard can only partly rebuild.
- Code: GitHub holds the source. Vercel can promote an older deployment for a quick rollback.
- Stock after any restore: do a physical count and correct stock manually.

## Day-to-day things the owner should know

- A "Stock short by N" badge on an order means more was sold than was in stock. Decide: restock and ship, offer a backorder, or refund in Stripe.
- A full refund in Stripe marks the order Refunded, but does not put stock back. Adjust stock by hand when goods return.
- Partial refunds do not change the order status in the dashboard.
- Products created directly in Stripe (not in the dashboard) are not stock-tracked and can always be bought.
