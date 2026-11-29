/**
 * /api/admin/products
 *
 * GET  — merged Stripe catalogue + Supabase admin metadata.
 * POST/PATCH/DELETE — intentionally disabled until a restricted admin key with
 * Stripe Products Write and Prices Write scopes is configured and reviewed.
 *
 * No live Stripe write is performed in this phase.
 */

const {
  adminHandler,
  assertStripeWritesDisabled,
  databaseError,
  getAdminClient,
  getStripeRead,
  listAll,
  mapAdminProduct,
  sendJson,
} = require('../../lib/admin-api');

const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;

function priceProductId(price) {
  if (!price) return '';
  if (typeof price.product === 'string') return price.product;
  return (price.product && price.product.id) || '';
}

async function handle(req, res, { admin, body, method }) {
  // The admin token is verified before this point. Writes always fail closed.
  if (method !== 'GET') {
    assertStripeWritesDisabled();
    return;
  }

  const stripe = getStripeRead();
  const supabase = getAdminClient();

  const [stripeProducts, stripePrices, metadataResult] = await Promise.all([
    listAll(stripe.products, {}),
    listAll(stripe.prices, { active: true, type: 'one_time', currency: 'usd' }),
    supabase
      .from('product_metadata')
      .select('stripe_product_id, category_id, stock, low_stock_threshold, featured, hidden, image_url, display_order, updated_at'),
  ]);

  if (metadataResult.error) throw databaseError(metadataResult.error);

  const metadataByProduct = new Map(
    (metadataResult.data || []).map((row) => [row.stripe_product_id, row]),
  );

  const pricesByProduct = new Map();
  for (const price of stripePrices) {
    if (!PRODUCT_ID_RE.test(priceProductId(price))) continue;
    if (price.active !== true || price.type !== 'one_time') continue;
    if (String(price.currency || '').toLowerCase() !== 'usd') continue;

    const list = pricesByProduct.get(priceProductId(price)) || [];
    list.push(price);
    pricesByProduct.set(priceProductId(price), list);
  }

  const products = stripeProducts.map((product) =>
    mapAdminProduct(product, metadataByProduct.get(product.id), pricesByProduct),
  );

  products.sort((a, b) =>
    (a.displayOrder - b.displayOrder) || a.name.localeCompare(b.name),
  );

  return sendJson(res, 200, products);
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET', 'POST', 'PATCH', 'DELETE']);
