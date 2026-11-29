/**
 * Shared helpers for /api/admin/* serverless functions.
 *
 * Security model:
 * - The browser sends only a Supabase access token. The service role key never
 *   leaves a Vercel function.
 * - Every request is authorized again on the server against an exact two-email
 *   allowlist and an active admin_profiles row.
 * - There is no owner role, no public registration and no dashboard provisioning.
 * - Stripe remains the source of truth for products/prices/payments.
 * - Stripe product writes are intentionally disabled in this integration phase.
 */

const MAX_BODY_BYTES = 64 * 1024;
const ADMIN_ALLOWLIST_VAR = 'ADMIN_ALLOWED_EMAILS';
const EMAIL_RE = /^\S+@\S+\.\S+$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

const supabaseClients = new Map();
const stripeClients = new Map();

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(body);
}

function envOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

/**
 * The dashboard is limited to exactly two administrator email addresses.
 * Addresses are supplied only through server configuration; no code or route
 * creates administrator accounts. Missing, malformed, duplicated or extra
 * entries fail closed.
 */
function getAllowedAdminEmails() {
  const raw = process.env[ADMIN_ALLOWLIST_VAR];
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new HttpError(
      503,
      'Administrator access is not configured. Set ADMIN_ALLOWED_EMAILS to exactly two approved email addresses.',
    );
  }

  const entries = raw
    .split(/[\s,;]+/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  if (entries.length !== 2 || new Set(entries).size !== 2 || entries.some((email) => !EMAIL_RE.test(email))) {
    throw new HttpError(503, 'ADMIN_ALLOWED_EMAILS must contain exactly two distinct, valid administrator email addresses.');
  }

  return entries;
}

function isAllowedAdminEmail(email) {
  if (typeof email !== 'string') return false;
  try {
    return getAllowedAdminEmails().includes(email.trim().toLowerCase());
  } catch {
    return false;
  }
}

function assertAllowedAdminEmail(email) {
  const allowed = getAllowedAdminEmails();
  if (typeof email !== 'string' || !allowed.includes(email.trim().toLowerCase())) {
    throw new HttpError(403, 'This account is not one of the approved administrator accounts.');
  }
}

function assertSameOrigin(req) {
  const origin = first(req.headers && req.headers.origin);
  if (!origin) return;

  const allowed = [
    envOrigin(process.env.SITE_URL),
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
  ].filter(Boolean);

  if (allowed.length === 0 || !allowed.includes(origin)) {
    throw new HttpError(403, 'Cross-origin admin requests are not allowed.');
  }
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object' && typeof req.body[Symbol.asyncIterator] !== 'function') {
    return req.body;
  }

  let raw = '';
  if (typeof req.body === 'string') {
    raw = req.body;
  } else if (Buffer.isBuffer(req.body)) {
    raw = req.body.toString('utf8');
  } else {
    for await (const chunk of req) {
      raw += chunk.toString('utf8');
      if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
        throw new HttpError(413, 'Request body is too large.');
      }
    }
  }

  if (!raw.trim()) return {};

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return parsed;
}

function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL && process.env.SUPABASE_URL.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.SUPABASE_SERVICE_ROLE_KEY.trim();

  if (!url || !serviceKey) {
    throw new HttpError(
      503,
      'Admin data is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as server-only Vercel variables.',
    );
  }

  const cacheKey = `${url}\n${serviceKey}`;
  if (supabaseClients.has(cacheKey)) return supabaseClients.get(cacheKey);

  let createClient;
  try {
    ({ createClient } = require('@supabase/supabase-js'));
  } catch {
    throw new HttpError(503, 'Supabase client dependency is unavailable.');
  }

  const client = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  supabaseClients.set(cacheKey, client);
  return client;
}

function getBearerToken(req) {
  const header = first(req.headers && req.headers.authorization);
  const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null;
  if (!match || !match[1].trim()) {
    throw new HttpError(401, 'Administrator sign-in is required.');
  }
  return match[1].trim();
}

async function requireAdmin(req) {
  const supabase = getSupabaseAdmin();
  const token = getBearerToken(req);

  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  if (userError || !userData || !userData.user) {
    throw new HttpError(401, 'Administrator sign-in is required.');
  }

  const user = userData.user;
  assertAllowedAdminEmail(user.email);

  const { data: profile, error: profileError } = await supabase
    .from('admin_profiles')
    .select('user_id, username, active')
    .eq('user_id', user.id)
    .maybeSingle();

  if (profileError) throw new HttpError(500, 'Unable to verify administrator access.');
  if (!profile || profile.active !== true) {
    throw new HttpError(403, 'This account does not have administrator access.');
  }

  return {
    userId: user.id,
    email: typeof user.email === 'string' ? user.email.toLowerCase() : '',
    username: typeof profile.username === 'string' ? profile.username : '',
  };
}

function getStripeRead() {
  const key = process.env.STRIPE_SECRET_KEY && process.env.STRIPE_SECRET_KEY.trim();
  if (!key) throw new HttpError(503, 'Stripe is not configured. Add STRIPE_SECRET_KEY.');
  if (!stripeClients.has(key)) {
    try {
      stripeClients.set(key, require('stripe')(key));
    } catch {
      throw new HttpError(503, 'Stripe client dependency is unavailable.');
    }
  }
  return stripeClients.get(key);
}

function assertStripeWritesDisabled() {
  throw new HttpError(
    501,
    'Stripe product writes are intentionally disabled in this integration phase. Configure a restricted STRIPE_ADMIN_SECRET_KEY with Products Write and Prices Write scopes, review the routes, then enable writes deliberately.',
  );
}

async function listAll(resource, params = {}, maxPages = 20) {
  const items = [];
  let startingAfter = null;

  for (let page = 0; page < maxPages; page += 1) {
    const response = await resource.list({
      ...params,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    const data = Array.isArray(response && response.data) ? response.data : [];
    items.push(...data);

    if (!response || !response.has_more) break;
    const last = data[data.length - 1];
    if (!last || !last.id) break;
    startingAfter = last.id;
  }

  return items;
}

function safeString(value, maxLength = 200, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLength);
}

function safeUrl(value, maxLength = 2048) {
  const candidate = safeString(value, maxLength);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function strictInteger(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value !== 'string' || !/^-?\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function databaseError(error) {
  if (error && error.code === '23505') return new HttpError(409, 'A record with those details already exists.');
  if (error && error.code === '23503') return new HttpError(409, 'This record is still referenced by other records.');
  if (error && error.code === 'PGRST116') return new HttpError(404, 'Record not found.');
  return new HttpError(500, 'Database request failed.');
}

function isoFromUnix(seconds) {
  const numeric = Number(seconds);
  return Number.isFinite(numeric) && numeric > 0 ? new Date(numeric * 1000).toISOString() : new Date(0).toISOString();
}

function mapAdminProduct(product, metadataRow, pricesByProduct) {
  const prices = (pricesByProduct.get(product.id) || [])
    .slice()
    .sort((a, b) => (a.unit_amount || 0) - (b.unit_amount || 0));

  const defaultPriceId = typeof product.default_price === 'string'
    ? product.default_price
    : (product.default_price && product.default_price.id) || null;
  const displayPrice = prices.find((price) => price.id === defaultPriceId) || prices[0] || null;
  const metadata = metadataRow || {};

  return {
    id: product.id,
    name: safeString(product.name, 200, 'Untitled product'),
    description: safeString(product.description, 4000),
    categoryId: metadata.category_id || null,
    price: displayPrice ? Number(displayPrice.unit_amount || 0) : 0,
    defaultPriceId: displayPrice ? displayPrice.id : null,
    imageUrl: safeUrl(metadata.image_url) || safeUrl(product.images && product.images[0]),
    stock: Number.isInteger(metadata.stock) ? metadata.stock : 0,
    lowStockThreshold: Number.isInteger(metadata.low_stock_threshold) ? metadata.low_stock_threshold : 5,
    status: product.active === false ? 'Archived' : metadata.hidden ? 'Hidden' : 'Active',
    featured: metadata.featured === true,
    updatedAt: metadata.updated_at || isoFromUnix(product.updated || product.created),
    displayOrder: Number.isInteger(metadata.display_order) ? metadata.display_order : 999,
  };
}

async function adminHandler(req, res, handler, methods = ['GET']) {
  try {
    const method = String(req.method || 'GET').toUpperCase();
    if (!methods.includes(method)) {
      res.setHeader('Allow', methods.join(', '));
      throw new HttpError(405, 'Method not allowed.');
    }

    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      assertSameOrigin(req);
    }

    const admin = await requireAdmin(req);
    const body = method === 'GET' || method === 'HEAD' ? {} : await readJson(req);
    const query = req.query && typeof req.query === 'object' ? req.query : {};
    await handler(req, res, { admin, body, query, method });
  } catch (error) {
    if (error instanceof HttpError) {
      return sendJson(res, error.status, { error: error.message });
    }
    console.error('[admin-api] unexpected error', error && error.message ? error.message : 'unknown');
    return sendJson(res, 500, { error: 'Admin request failed.' });
  }
}

module.exports = {
  HttpError,
  adminHandler,
  assertAllowedAdminEmail,
  assertStripeWritesDisabled,
  databaseError,
  first,
  getAdminClient: getSupabaseAdmin,
  getAllowedAdminEmails,
  getStripeRead,
  isAllowedAdminEmail,
  isoFromUnix,
  listAll,
  mapAdminProduct,
  readJson,
  safeString,
  safeUrl,
  sendJson,
  strictInteger,
};
