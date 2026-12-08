/**
 * GET /api/get-products — Fetches active, purchasable products from Stripe
 *
 * Supports: ?featured=true&limit=4&category=haircare
 *
 * Only products that have at least one active, one-time, USD Price are
 * returned. Products without a usable price are skipped without breaking
 * the rest of the catalogue.
 *
 * SETUP: Add STRIPE_SECRET_KEY to Vercel environment variables.
 */

const MAX_PRODUCTS = 200;
const MAX_PAGES = 10;
const ALLOWED_CURRENCY = 'usd';
const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;

// Off by default. Set CATALOGUE_DIAGNOSTICS=true in Vercel only while debugging;
// it logs raw product and price data on every uncached request.
const CATALOGUE_DIAGNOSTICS_ENABLED = String(process.env.CATALOGUE_DIAGNOSTICS || '').toLowerCase() === 'true';
const DIAG_MAX_DETAILS = 200;

const { isStripeKeyAllowed } = require('../lib/stripe-env');
const { availabilityFor, loadAvailability } = require('../lib/inventory');

let stripeClient = null;

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  // Refuses a live key in Preview/local so a mistaken variable cannot charge real cards.
  if (!isStripeKeyAllowed(key)) return null;
  if (!stripeClient) {
    try {
      stripeClient = require('stripe')(key);
    } catch {
      return null;
    }
  }
  return stripeClient;
}

function diagLog(label, payload) {
  if (!CATALOGUE_DIAGNOSTICS_ENABLED) return;

  try {
    console.log(`[catalogue-diag] ${label} ${JSON.stringify(payload)}`);
  } catch {
    console.log(`[catalogue-diag] ${label} serialization-failed`);
  }
}

// Vercel query params can be string | string[]
const first = (value) => (Array.isArray(value) ? value[0] : value);

function safeString(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function safeImageUrl(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > 2048) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.href;
  } catch {
    return '';
  }
}

function safeImages(images) {
  if (!Array.isArray(images)) return [];
  return images.map(safeImageUrl).filter(Boolean).slice(0, 8);
}

function sanitizeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  const clean = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof key === 'string' && key.length <= 100 && typeof value === 'string' && value.length <= 500) {
      clean[key] = value;
    }
  }
  return clean;
}

// Only an explicit true value hides a product. Missing, false or malformed
// metadata must leave the product visible.
function isHiddenProduct(product) {
  const hidden = product && product.metadata && product.metadata.hidden;
  return hidden === true || (typeof hidden === 'string' && hidden.trim().toLowerCase() === 'true');
}

function usablePrice(price) {
  if (!price || typeof price !== 'object') return false;
  if (price.active !== true) return false;
  if (price.type !== 'one_time' || price.recurring) return false;
  if (price.currency !== ALLOWED_CURRENCY) return false;
  if (!Number.isInteger(price.unit_amount) || price.unit_amount <= 0) return false;
  return true;
}

function diagPriceAttributes(price) {
  if (!price || typeof price !== 'object') return { invalid: true };

  const linkedProduct = price.product;
  const productId = typeof linkedProduct === 'string'
    ? linkedProduct
    : (linkedProduct && typeof linkedProduct === 'object' ? linkedProduct.id : null);

  return {
    id: safeString(price.id, 80) || null,
    productId: safeString(productId, 80) || null,
    active: price.active === true,
    currency: typeof price.currency === 'string'
      ? safeString(price.currency, 12) || null
      : null,
    type: typeof price.type === 'string'
      ? safeString(price.type, 40) || null
      : null,
    recurring: Boolean(price.recurring),
    unitAmount: Number.isInteger(price.unit_amount) ? price.unit_amount : null,
    passesUsablePrice: usablePrice(price),
  };
}

function diagProductAttributes(product) {
  if (!product || typeof product !== 'object') return { invalid: true };

  const defaultPrice = product.default_price;
  let defaultPriceInfo = null;

  if (defaultPrice && typeof defaultPrice === 'object') {
    defaultPriceInfo = {
      ...diagPriceAttributes(defaultPrice),
      expanded: true,
    };
  } else if (typeof defaultPrice === 'string') {
    defaultPriceInfo = {
      id: safeString(defaultPrice, 80) || null,
      expanded: false,
    };
  } else if (defaultPrice) {
    defaultPriceInfo = {
      id: null,
      expanded: false,
      unexpectedType: typeof defaultPrice,
    };
  }

  return {
    id: safeString(product.id, 80) || null,
    name: typeof product.name === 'string'
      ? safeString(product.name, 80) || null
      : null,
    active: product.active === true,
    hasDefaultPrice: Boolean(defaultPrice),
    defaultPrice: defaultPriceInfo,
    metadataFeatured: product.metadata && typeof product.metadata.featured === 'string'
      ? safeString(product.metadata.featured, 60) || null
      : null,
    metadataCategory: product.metadata && typeof product.metadata.category === 'string'
      ? safeString(product.metadata.category, 60) || null
      : null,
    metadataDisplayOrder: product.metadata && typeof product.metadata.display_order === 'string'
      ? safeString(product.metadata.display_order, 60) || null
      : null,
  };
}

function variantLabel(price) {
  const candidates = [
    price.nickname,
    price.metadata && price.metadata.size,
    price.metadata && price.metadata.variant,
    price.metadata && price.metadata.label,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().slice(0, 60);
    }
  }
  return '';
}

function displayOrder(product) {
  const parsed = parseInt(product.metadata && product.metadata.display_order, 10);
  return Number.isFinite(parsed) ? parsed : 999;
}

/**
 * Walk a Stripe list endpoint until every page has been read.
 * MAX_PAGES keeps a runaway catalogue from making an unbounded request.
 */
async function listAll(resource, params, stats) {
  const results = [];
  let startingAfter;

  if (stats) {
    stats.pagesFetched = 0;
    stats.lastPageItemCount = 0;
    stats.lastPageHasMore = false;
    stats.hitMaxPages = false;
    stats.stopReason = 'not_started';
  }

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await resource.list({
      ...params,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });

    if (stats) {
      stats.pagesFetched = page + 1;
      stats.lastPageHasMore = Boolean(response && response.has_more);
    }

    if (!response || !Array.isArray(response.data)) {
      if (stats) stats.stopReason = 'invalid_response';
      break;
    }

    if (stats) stats.lastPageItemCount = response.data.length;
    results.push(...response.data);

    if (!response.has_more || response.data.length === 0) {
      if (stats) {
        stats.stopReason = response.data.length === 0
          ? 'empty_page'
          : 'no_more';
      }
      break;
    }

    startingAfter = response.data[response.data.length - 1].id;

    if (stats && page === MAX_PAGES - 1) {
      stats.hitMaxPages = true;
      stats.stopReason = 'max_pages_reached';
    }
  }

  if (stats) stats.rawCount = results.length;
  return results;
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    return res.status(204).end();
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const stripe = getStripe();
  if (!stripe) {
    console.error('Catalogue configuration error: STRIPE_SECRET_KEY is missing or invalid');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: 'Catalogue is not configured', products: [] });
  }

  try {
    const params = req.query || {};
    const requestedLimit = parseInt(first(params.limit), 10);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), MAX_PRODUCTS)
      : 100;

    const diagFeaturedRequested =
      String(first(params.featured)).toLowerCase() === 'true';

    const diagCategoryRaw = first(params.category);

    const diagWantedCategory =
      typeof diagCategoryRaw === 'string' && diagCategoryRaw.trim()
        ? diagCategoryRaw.trim().toLowerCase()
        : null;

    // Fetch active products and all active one-time USD prices. Fetching prices
    // separately lets us include products whose default price is inactive or
    // missing, while still requiring a real Stripe Price for every card.
    const productListStats = {};
    const priceListStats = {};

    const [rawProducts, rawPrices] = await Promise.all([
      listAll(stripe.products, {
        active: true,
        limit: 100,
        expand: ['data.default_price'],
      }, productListStats),
      listAll(stripe.prices, {
        active: true,
        type: 'one_time',
        currency: ALLOWED_CURRENCY,
        limit: 100,
      }, priceListStats),
    ]);

    diagLog('fetch', {
      rawProductCount: rawProducts.length,
      rawPriceCount: rawPrices.length,
      productPagination: {
        pagesFetched: productListStats.pagesFetched || 0,
        rawCount: productListStats.rawCount || 0,
        lastPageItemCount: productListStats.lastPageItemCount || 0,
        lastPageHasMore: Boolean(productListStats.lastPageHasMore),
        hitMaxPages: Boolean(productListStats.hitMaxPages),
        stopReason: productListStats.stopReason || 'not_started',
      },
      pricePagination: {
        pagesFetched: priceListStats.pagesFetched || 0,
        rawCount: priceListStats.rawCount || 0,
        lastPageItemCount: priceListStats.lastPageItemCount || 0,
        lastPageHasMore: Boolean(priceListStats.lastPageHasMore),
        hitMaxPages: Boolean(priceListStats.hitMaxPages),
        stopReason: priceListStats.stopReason || 'not_started',
      },
      request: {
        limit,
        featuredRequested: diagFeaturedRequested,
        categoryRequested: Boolean(diagWantedCategory),
        category: diagWantedCategory
          ? safeString(diagWantedCategory, 60)
          : null,
      },
    });

    diagLog('products-raw', {
      total: rawProducts.length,
      logged: Math.min(rawProducts.length, DIAG_MAX_DETAILS),
      truncated: rawProducts.length > DIAG_MAX_DETAILS,
      products: rawProducts
        .slice(0, DIAG_MAX_DETAILS)
        .map(diagProductAttributes),
    });

    diagLog('prices-raw', {
      total: rawPrices.length,
      logged: Math.min(rawPrices.length, DIAG_MAX_DETAILS),
      truncated: rawPrices.length > DIAG_MAX_DETAILS,
      prices: rawPrices
        .slice(0, DIAG_MAX_DETAILS)
        .map(diagPriceAttributes),
    });

    const activeProducts = rawProducts.filter((product) =>
      product &&
      product.active === true &&
      typeof product.id === 'string' &&
      PRODUCT_ID_RE.test(product.id)
    );
    const visibleProducts = activeProducts.filter((product) => !isHiddenProduct(product));
    const activeProductIds = new Set(visibleProducts.map((product) => product.id));

    diagLog('stage-products-active', {
      countBefore: rawProducts.length,
      countAfter: activeProducts.length,
      removed: rawProducts.length - activeProducts.length,
    });

    diagLog('stage-products-visible', {
      countBefore: activeProducts.length,
      countAfter: visibleProducts.length,
      hiddenRemoved: activeProducts.length - visibleProducts.length,
    });

    // Group usable prices by their product ID.
    const pricesByProduct = new Map();
    let diagPricesPassedUsablePrice = 0;
    let diagPricesFailedUsablePrice = 0;
    let diagPricesFailedProductMatch = 0;
    let diagPricesGrouped = 0;

    for (const rawPrice of rawPrices) {
      if (!usablePrice(rawPrice)) {
        diagPricesFailedUsablePrice += 1;
        continue;
      }

      diagPricesPassedUsablePrice += 1;

      const productId = typeof rawPrice.product === 'string'
        ? rawPrice.product
        : (rawPrice.product && rawPrice.product.id);

      if (!productId || !activeProductIds.has(productId)) {
        diagPricesFailedProductMatch += 1;
        continue;
      }

      if (!pricesByProduct.has(productId)) pricesByProduct.set(productId, []);
      pricesByProduct.get(productId).push(rawPrice);

      diagPricesGrouped += 1;
    }

    diagLog('stage-prices-usable', {
      countBefore: rawPrices.length,
      countAfter: diagPricesPassedUsablePrice,
      removed: diagPricesFailedUsablePrice,
    });

    diagLog('stage-prices-product-match', {
      countBefore: diagPricesPassedUsablePrice,
      countAfter: diagPricesGrouped,
      removed: diagPricesFailedProductMatch,
    });

    let products = [];

    let diagProductsWithUsablePrices = 0;
    let diagProductsSkippedNoPrices = 0;

    for (const product of visibleProducts) {
      const prices = (pricesByProduct.get(product.id) || [])
        .slice()
        .sort((a, b) => a.unit_amount - b.unit_amount);

      if (prices.length === 0) {
        diagProductsSkippedNoPrices += 1;
        continue;
      }

      diagProductsWithUsablePrices += 1;

      const defaultPriceId = typeof product.default_price === 'string'
        ? product.default_price
        : (product.default_price && product.default_price.id);
      const defaultPrice = prices.find((price) => price.id === defaultPriceId) || null;
      const displayPrice = defaultPrice || prices[0];

      const variants = prices.map((price) => ({
        priceId: price.id,
        amount: price.unit_amount,
        currency: price.currency,
        label: variantLabel(price),
      }));

      products.push({
        id: product.id,
        name: safeString(product.name, 250) || 'Product',
        description: safeString(product.description, 5000),
        images: safeImages(product.images),
        priceId: displayPrice.id,
        price: displayPrice.unit_amount,
        currency: displayPrice.currency,
        priceIsFrom: !defaultPrice && prices.length > 1,
        variants,
        metadata: sanitizeMetadata(product.metadata),
        active: true,
        created: Number.isFinite(product.created) ? product.created : 0,
      });
    }

    diagLog('stage-products-usable-prices', {
      countBefore: visibleProducts.length,
      countAfter: diagProductsWithUsablePrices,
      removed: diagProductsSkippedNoPrices,
    });

    // Preserve the existing featured/category filters.
    const countBeforeFeatured = products.length;
    if (String(first(params.featured)).toLowerCase() === 'true') {
      products = products.filter((product) =>
        String(product.metadata.featured || '').toLowerCase() === 'true'
      );
    }

    diagLog('stage-featured', {
      applied: diagFeaturedRequested,
      countBefore: countBeforeFeatured,
      countAfter: products.length,
      removed: countBeforeFeatured - products.length,
    });

    const countBeforeCategory = products.length;
    const category = first(params.category);
    if (typeof category === 'string' && category.trim()) {
      const wanted = category.trim().toLowerCase();
      products = products.filter((product) =>
        String(product.metadata.category || '').toLowerCase() === wanted
      );
    }

    diagLog('stage-category', {
      applied: Boolean(diagWantedCategory),
      category: diagWantedCategory
        ? safeString(diagWantedCategory, 60)
        : null,
      countBefore: countBeforeCategory,
      countAfter: products.length,
      removed: countBeforeCategory - products.length,
    });

    // Preserve display_order sorting, with a stable name fallback.
    const countBeforeSort = products.length;
    products.sort((a, b) =>
      displayOrder(a) - displayOrder(b) ||
      a.name.localeCompare(b.name)
    );

    diagLog('stage-sort', {
      countBefore: countBeforeSort,
      countAfter: products.length,
      removed: countBeforeSort - products.length,
    });

    const countBeforeLimit = products.length;
    products = products.slice(0, limit);

    // Add stock status (never exact counts). If stock cannot be read the
    // catalogue still loads; checkout re-checks stock and is authoritative.
    const stockMap = await loadAvailability(products.map((product) => product.id));
    products = products.map((product) => ({ ...product, ...availabilityFor(product.id, stockMap) }));

    diagLog('stage-limit', {
      limit,
      countBefore: countBeforeLimit,
      countAfter: products.length,
      removed: countBeforeLimit - products.length,
    });

    diagLog('final', {
      finalCount: products.length,
    });

    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({ products, count: products.length });
  } catch (error) {
    diagLog('error', {
      message: safeString(error && error.message, 300) || null,
      type: safeString(error && error.type, 80) || null,
      code: safeString(error && error.code, 80) || null,
      status: Number.isFinite(error && error.status)
        ? error.status
        : (
            Number.isFinite(error && error.statusCode)
              ? error.statusCode
              : null
          ),
    });
    console.error('Stripe catalogue error:', error.message);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'Failed to load products', products: [] });
  }
};
