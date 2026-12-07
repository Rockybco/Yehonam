/**
 * POST /api/create-checkout — Creates a Stripe Checkout Session
 *
 * Security:
 * - The browser only sends Stripe Price IDs and quantities.
 * - Every Price ID is looked up again on the server before checkout.
 * - Prices must be active, one-time, USD, and belong to an active product.
 * - Amounts always come from Stripe, never from the browser.
 * - Success/cancel URLs are built server-side from the current deployment.
 *   Preview uses the deployment URL supplied by Vercel; Production always
 *   uses the canonical site origin. Browser-supplied URLs and hosts are
 *   never used.
 * - Shipping address is collected during checkout, but no flat shipping
 *   rate is charged; the session total is the product total.
 *
 * SETUP:
 * 1. Add STRIPE_SECRET_KEY to Vercel environment variables.
 * 2. SITE_URL is only used for local/non-Vercel environments. Hosted Preview
 *    deployments use VERCEL_URL, and Production uses the canonical origin.
 * 3. Never expose STRIPE_SECRET_KEY in frontend code.
 */

const MAX_LINE_ITEMS = 20;
const MAX_QTY_PER_ITEM = 10;
const MAX_TOTAL_QTY = 50;
const ALLOWED_CURRENCY = 'usd';
const PRICE_ID_RE = /^price_[A-Za-z0-9]+$/;
const SITE_URL_FALLBACK = 'https://yehonam.com';
const VERCEL_PREVIEW_HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+vercel\.app$/i;

const { isStripeKeyAllowed } = require('../lib/stripe-env');
const { findShortages, getStockMap } = require('../lib/inventory');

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

// Vercel query/header values can be string | string[]
const first = (value) => (Array.isArray(value) ? value[0] : value);

function parseBody(req) {
  let body;
  try {
    body = req.body;
  } catch {
    return null;
  }

  if (body == null) return {};
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (typeof body === 'object' && !Buffer.isBuffer(body)) return body;
  return null;
}

function normalizeOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Preview checkouts must return to the deployment that created them.
 * VERCEL_URL is deployment-scoped and supplied by Vercel; SITE_URL is
 * intentionally ignored here so a Preview cannot fall back to Production.
 */
function getPreviewOrigin() {
  const vercelUrl = typeof process.env.VERCEL_URL === 'string'
    ? process.env.VERCEL_URL.trim()
    : '';

  if (!VERCEL_PREVIEW_HOST_RE.test(vercelUrl)) return null;
  return `https://${vercelUrl.toLowerCase()}`;
}

function getSiteUrl() {
  if (process.env.VERCEL_ENV === 'preview') {
    return getPreviewOrigin();
  }

  if (process.env.VERCEL_ENV === 'production') {
    return SITE_URL_FALLBACK;
  }

  return normalizeOrigin(process.env.SITE_URL || SITE_URL_FALLBACK);
}

/**
 * Validate the shape of the submitted cart and merge duplicate Price IDs.
 * Returns { items } or { error }.
 */
function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { error: 'No items provided' };
  }
  if (rawItems.length > MAX_LINE_ITEMS) {
    return { error: 'Too many items in cart' };
  }

  const merged = new Map();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: 'Invalid item' };
    }

    // Accept `priceId`; also accept the old `price` field, which held a Price ID.
    const priceId = typeof raw.priceId === 'string'
      ? raw.priceId
      : (typeof raw.price === 'string' ? raw.price : '');

    if (!PRICE_ID_RE.test(priceId) || priceId.length > 255) {
      return { error: 'Invalid item' };
    }

    if (typeof raw.quantity !== 'number' || !Number.isInteger(raw.quantity)) {
      return { error: 'Quantity must be a whole number' };
    }
    if (raw.quantity < 1 || raw.quantity > MAX_QTY_PER_ITEM) {
      return { error: `Quantity must be between 1 and ${MAX_QTY_PER_ITEM}` };
    }

    merged.set(priceId, (merged.get(priceId) || 0) + raw.quantity);
  }

  if (merged.size > MAX_LINE_ITEMS) {
    return { error: 'Too many items in cart' };
  }

  const items = [];
  let totalQuantity = 0;

  for (const [priceId, quantity] of merged) {
    if (quantity > MAX_QTY_PER_ITEM) {
      return { error: `Quantity must be between 1 and ${MAX_QTY_PER_ITEM}` };
    }
    totalQuantity += quantity;
    items.push({ priceId, quantity });
  }

  if (totalQuantity > MAX_TOTAL_QTY) {
    return { error: 'Cart quantity limit exceeded' };
  }

  return { items };
}

/**
 * Confirm a Price ID is still purchasable and belongs to an active product.
 * Returns { price, productId, productName }, or null when it is not usable.
 */
async function validatePrice(stripe, priceId) {
  const price = await stripe.prices.retrieve(priceId, { expand: ['product'] });

  if (!price || price.active !== true) return null;
  if (price.type !== 'one_time' || price.recurring) return null;
  if (price.currency !== ALLOWED_CURRENCY) return null;
  if (!Number.isInteger(price.unit_amount) || price.unit_amount <= 0) return null;

  let product = price.product;
  if (!product || typeof product === 'string') {
    if (!product) return null;
    product = await stripe.products.retrieve(product);
  }

  if (!product || product.active !== true || product.deleted === true) return null;

  return {
    price,
    productId: typeof product.id === 'string' ? product.id : '',
    productName: typeof product.name === 'string' ? product.name : '',
  };
}

function shortageMessage(shortages, names) {
  const parts = shortages.map((shortage) => {
    const name = names.get(shortage.productId) || 'This item';
    return shortage.available <= 0
      ? `"${name}" is sold out.`
      : `Only ${shortage.available} of "${name}" left.`;
  });
  return `${parts.join(' ')} Please update your cart.`.slice(0, 400);
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const stripe = getStripe();
  if (!stripe) {
    console.error('Checkout configuration error: STRIPE_SECRET_KEY is missing or invalid');
    return res.status(503).json({ error: 'Checkout is not configured' });
  }

  const siteUrl = getSiteUrl();
  if (!siteUrl) {
    console.error('Checkout configuration error: redirect origin is missing or invalid for this environment');
    return res.status(503).json({ error: 'Checkout is not configured' });
  }

  const body = parseBody(req);
  if (!body) {
    return res.status(400).json({ error: 'Invalid request body' });
  }

  const normalized = normalizeItems(body.items);
  if (normalized.error) {
    return res.status(400).json({ error: normalized.error });
  }

  try {
    // Re-check every price against Stripe. Any missing/inactive price blocks
    // the whole checkout instead of silently charging a different amount.
    const lineItems = await Promise.all(normalized.items.map(async (item) => {
      const checked = await validatePrice(stripe, item.priceId);
      if (!checked) return null;
      return {
        price: checked.price.id,
        quantity: item.quantity,
        productId: checked.productId,
        productName: checked.productName,
      };
    }));

    if (lineItems.some((item) => item === null)) {
      return res.status(400).json({ error: 'One or more items are no longer available' });
    }

    // Stock check. Several prices (sizes) can belong to one product, so the
    // quantities are summed per product before comparing with stock. Products
    // without a stock record are untracked and always allowed.
    const requestedByProduct = new Map();
    const productNames = new Map();
    for (const line of lineItems) {
      if (!line.productId) continue;
      requestedByProduct.set(line.productId, (requestedByProduct.get(line.productId) || 0) + line.quantity);
      productNames.set(line.productId, line.productName);
    }

    let stockResult;
    try {
      stockResult = await getStockMap([...requestedByProduct.keys()]);
    } catch (stockError) {
      // Fail closed: do not sell what we cannot confirm is in stock.
      console.error('Checkout stock check failed:', stockError && stockError.message);
      return res.status(503).json({ error: 'We could not confirm stock right now. Please try again in a moment.' });
    }

    if (!stockResult.configured) {
      console.error('Checkout stock check skipped: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set in this environment');
    } else {
      const shortages = findShortages(requestedByProduct, stockResult.stock);
      if (shortages.length > 0) {
        return res.status(409).json({
          error: shortageMessage(shortages, productNames),
          unavailable: shortages.map((shortage) => ({
            productId: shortage.productId,
            name: productNames.get(shortage.productId) || '',
            available: shortage.available,
          })),
        });
      }
    }

    const totalQuantity = normalized.items.reduce((sum, item) => sum + item.quantity, 0);

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: lineItems.map(({ price, quantity }) => ({ price, quantity })),
      success_url: `${siteUrl}/confirmation.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl}/cart.html`,
      billing_address_collection: 'required',
      shipping_address_collection: {
        allowed_countries: ['GB', 'US', 'CA', 'AU', 'NG', 'GH', 'ZA', 'DE', 'FR', 'NL', 'IE'],
      },
      allow_promotion_codes: true,
      metadata: {
        source: 'yehonam-website',
        total_quantity: String(totalQuantity),
        created_at: new Date().toISOString(),
      },
    });

    if (!session || !session.url) {
      console.error('Checkout error: Stripe did not return a session URL');
      return res.status(502).json({ error: 'Unable to start checkout right now' });
    }

    return res.status(200).json({ id: session.id, url: session.url });
  } catch (error) {
    // Bad/expired Price IDs surface as StripeInvalidRequestError. Treat these
    // as a normal "item unavailable" response, not a server outage.
    if (error && (error.type === 'StripeInvalidRequestError' || error.code === 'resource_missing')) {
      console.error('Checkout validation error:', error.message);
      return res.status(400).json({ error: 'One or more items are no longer available' });
    }

    console.error('Checkout error:', error.message);
    return res.status(502).json({ error: 'Unable to start checkout right now' });
  }
};
