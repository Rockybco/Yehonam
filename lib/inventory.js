/**
 * Read-only stock lookups for the storefront and checkout.
 *
 * Stock lives in Supabase (product_metadata.stock). Stripe stays the catalogue.
 * Only products that have a product_metadata row are tracked; anything else is
 * treated as untracked and always purchasable, which keeps products created
 * directly in Stripe working.
 *
 * Deduction happens in the database when a paid order is recorded (migration
 * 0011), never here.
 */

const { getAdminClient } = require('./admin-api');

const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;

/**
 * Returns { configured, stock } where stock is a Map of
 * productId -> { stock, lowStockThreshold } for tracked products only.
 * configured is false when Supabase environment variables are missing, so
 * callers can decide whether to degrade or fail.
 * Throws when Supabase is configured but the query fails.
 */
async function getStockMap(productIds) {
  const ids = [...new Set((Array.isArray(productIds) ? productIds : [])
    .filter((id) => typeof id === 'string' && PRODUCT_ID_RE.test(id)))];

  let supabase;
  try {
    supabase = getAdminClient();
  } catch (error) {
    if (error && error.status === 503) return { configured: false, stock: new Map() };
    throw error;
  }

  if (ids.length === 0) return { configured: true, stock: new Map() };

  const { data, error } = await supabase
    .from('product_metadata')
    .select('stripe_product_id, stock, low_stock_threshold')
    .in('stripe_product_id', ids);

  if (error) {
    const failure = new Error('Unable to read stock levels');
    failure.code = error.code || 'database_error';
    throw failure;
  }

  const stock = new Map();
  for (const row of data || []) {
    stock.set(row.stripe_product_id, {
      stock: Number.isInteger(row.stock) ? Math.max(0, row.stock) : 0,
      lowStockThreshold: Number.isInteger(row.low_stock_threshold) ? row.low_stock_threshold : 5,
    });
  }
  return { configured: true, stock };
}

/** Public availability for one product. Never exposes exact counts. */
function availabilityFor(productId, stockMap) {
  const entry = stockMap && stockMap.get(productId);
  if (!entry) return { inStock: true, lowStock: false };
  return {
    inStock: entry.stock > 0,
    lowStock: entry.stock > 0 && entry.stock <= entry.lowStockThreshold,
  };
}

/**
 * Compares requested quantities (productId -> quantity) with stock.
 * Returns the shortages: [{ productId, requested, available }].
 */
function findShortages(requestedByProduct, stockMap) {
  const shortages = [];
  for (const [productId, requested] of requestedByProduct) {
    const entry = stockMap.get(productId);
    if (!entry) continue;
    if (entry.stock < requested) {
      shortages.push({ productId, requested, available: entry.stock });
    }
  }
  return shortages;
}

/**
 * Public-catalogue helper: looks up availability for the listed products.
 * Never throws. If stock cannot be read the catalogue still loads and shows
 * products as available (checkout re-checks stock and is authoritative).
 */
async function loadAvailability(productIds) {
  try {
    const result = await getStockMap(productIds);
    return result.stock;
  } catch (error) {
    console.error('Stock lookup failed for catalogue:', error && error.message);
    return new Map();
  }
}

module.exports = { availabilityFor, findShortages, getStockMap, loadAvailability };
