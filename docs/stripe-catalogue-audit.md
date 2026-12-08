# Stripe catalogue retrieval audit

## Scope

Reviewed `api/get-products.js`, `api/get-product.js`,
`api/create-checkout.js`, `api/verify-order.js`, `api/webhook.js`, `vercel.json`
and the production diagnostic output reported for commit `a684388`.

No change was made to the storefront catalogue logic in this phase.

## What the current storefront logic does

`get-products.js`:

1. Lists active Stripe products with `expand: ['data.default_price']`.
2. Separately lists Prices with `active: true`, `type: 'one_time'` and
   `currency: 'usd'`.
3. Drops Prices that fail `usablePrice()` (active, one-time, no recurring object,
   USD, integer amount above zero).
4. Drops Products that have no remaining usable Price.
5. Applies optional `featured=true` and `category=<value>` filters using exact
   lowercase string matching on product metadata.
6. Sorts by metadata `display_order`, then name, and applies `limit`.

`create-checkout.js` independently re-retrieves every submitted Price ID and
requires an active one-time USD Price on an active Product. That validation is
intentionally strict and was not weakened.

## Reported observation

Production diagnostics showed an active product named **Kuku’s Nectar Glow Oil**
with an expanded default Price of `$18` that is recurring. The separate
`GET /v1/prices` request returned zero results.

These two facts are compatible. The expanded `default_price` can be a recurring
Price, while the separate list request filters for active one-time USD Prices.
If that product has no other active one-time USD Price, it is correctly skipped
by the storefront because checkout cannot safely sell a recurring Price through
the one-time checkout flow.

However, this does **not** explain every possible missing product. "Zero prices"
from the separate list also needs to be interpreted against the exact filters,
account mode and pagination logs before changing code.

## Possible causes to check

1. **Recurring default Price.** The expanded default Price is `$18` recurring,
   so it cannot satisfy `usablePrice()`. Check whether the product has any
   active one-time USD Price.
2. **Filtered `/v1/prices` request.** The endpoint in `get-products.js` asks
   Stripe for `active=true&type=one_time&currency=usd`. A manual request with
   those filters returns none when every Price is inactive, recurring, another
   currency, or has no positive integer `unit_amount`.
3. **Stripe mode/account mismatch.** Test-mode and live-mode keys return
   different catalogues. Confirm the diagnostic deployment used the intended
   live restricted key and that the manual request used the same account/mode.
4. **Pagination truncation.** `listAll()` walks at most `MAX_PAGES = 10` pages.
   An account with more than roughly 1,000 Products or filtered Prices could be
   truncated. Check `productPagination.hitMaxPages`,
   `pricePagination.hitMaxPages` and `stopReason` in the logs.
5. **Product link on Price.** A Price is grouped only when `price.product`
   resolves to an active Product id matching `^prod_[A-Za-z0-9]+$`. Check
   `stage-prices-product-match`.
6. **Metadata filters.** `featured=true` and `category=...` are applied after
   Price filtering. Missing, differently cased or differently named metadata
   can hide an otherwise valid product from the homepage/shop query.
7. **Display order and limit.** A product may exist in the API response but be
   below the requested `limit`, especially on the homepage featured section.
8. **Product status.** `active: true` intentionally excludes archived Stripe
   products.

## Diagnostic fields already present

The diagnostic commit logs `[catalogue-diag]` entries with these useful fields:

- `fetch.rawProductCount`, `fetch.rawPriceCount`
- `productPagination` / `pricePagination` (`pagesFetched`, `stopReason`,
  `hitMaxPages`)
- `stage-products-active`
- `stage-prices-usable`
- `stage-prices-product-match`
- `stage-products-usable-prices`
- `stage-featured`, `stage-category`, `stage-sort`, `stage-limit`
- `final.finalCount`

Vercel Production Runtime Logs from `a684388` are still required to determine
which stage removed the expected products.

## Recommendation

Do not change `get-products.js` yet. First compare the diagnostic stage counts
with the Stripe Dashboard for the same account/mode. If the recurring default
Price is confirmed, the fix is catalogue data work in Stripe — add an active
one-time USD Price for that product — not a code change that would allow
recurring prices into a one-time checkout.
