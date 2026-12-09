
/**
 * Shared helpers for /api/admin/* serverless functions.
 *
 * Security model:
 * - The browser sends only a Supabase access token. The service role key never
 *   leaves a Vercel function.
 * - Every privileged request is authorized again on the server against an
 *   active DB-backed admin_profiles row and its role.
 * - Exactly one active owner is enforced by a partial unique index and by
 *   service-role-only transfer/revocation functions.
 * - Invitations are created only by an active owner through Supabase Auth.
 *   There is no public signup or unauthenticated ownership claim.
 * - Stripe remains the source of truth for products/prices/payments.
 * - Stripe catalogue reads and restricted admin writes use separate server-only keys.
 */

const crypto = require('crypto');
const { adminSiteOrigin, allowedAdminOrigins } = require('./site-url');
const { isStripeKeyAllowed } = require('./stripe-env');

const MAX_BODY_BYTES = 64 * 1024;
const EMAIL_RE = /^\S+@\S+\.\S+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{32,200}$/;
const OWNERSHIP_CONFIRMATION = 'TRANSFER OWNERSHIP';
const INVITE_TTL_MINUTES = 15;
const INVITE_TTL_MS = INVITE_TTL_MINUTES * 60 * 1000;
const AUTH_USER_PAGE_SIZE = 200;
const MAX_AUTH_USER_PAGES = 50;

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

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  return email.length <= 320 && EMAIL_RE.test(email) ? email : '';
}

function requireEmail(value, label = 'Email address') {
  const email = normalizeEmail(value);
  if (!email) throw new HttpError(400, `${label} must be a valid email address.`);
  return email;
}

function requireUuid(value, label = 'ID') {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!UUID_RE.test(id)) throw new HttpError(400, `A valid ${label} is required.`);
  return id;
}

function requireInviteToken(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!INVITE_TOKEN_RE.test(token)) throw new HttpError(400, 'A valid invitation token is required.');
  return token;
}

function hashInviteToken(token) {
  const value = typeof token === 'string' ? token.trim() : '';
  if (!INVITE_TOKEN_RE.test(value)) throw new HttpError(400, 'A valid invitation token is required.');
  return crypto.createHash('sha256').update(value).digest('hex');
}

function createInviteToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, tokenHash: hashInviteToken(token) };
}

function usernameFromEmail(email, userId) {
  const local = String(email || '').split('@')[0]
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30) || 'admin';
  const suffix = String(userId || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'invited';
  return `${local}-${suffix}`.slice(0, 40);
}

function inviteRedirectUrl(token) {
  // Production and local use SITE_URL. Preview uses its own deployment origin
  // so an invitation sent from Preview can never point at Production.
  const base = adminSiteOrigin();
  if (!base) {
    if (process.env.VERCEL_ENV === 'preview') {
      throw new HttpError(503, 'The Preview deployment URL (VERCEL_URL) is unavailable, so invitations cannot be sent.');
    }
    const configured = typeof process.env.SITE_URL === 'string' ? process.env.SITE_URL.trim() : '';
    throw new HttpError(
      503,
      configured
        ? 'SITE_URL must be a valid absolute URL.'
        : 'SITE_URL must be configured before sending administrator invitations.',
    );
  }
  let url;
  try {
    url = new URL('/admin/accept-invite', base);
  } catch {
    throw new HttpError(503, 'SITE_URL must be a valid absolute URL.');
  }
  url.searchParams.set('invite', token);
  return url.toString();
}

function assertSameOrigin(req) {
  const origin = first(req.headers && req.headers.origin);
  if (!origin) return;

  const allowed = allowedAdminOrigins();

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
      // Supabase Auth's server-side invitation call deliberately rejects a code
      // challenge: the browser that starts an invitation is never the browser
      // that accepts it, so there is no verifier to pair with the auth code.
      // Issuing invitation and magic-link emails therefore has to stay on the
      // implicit grant, which the dashboard parses on /admin/accept-invite.
      // Password sign-in and password recovery are browser-initiated and use
      // PKCE. Pinning the flow here stops a future client default change from
      // silently issuing links this server can never complete.
      flowType: 'implicit',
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

async function getAuthenticatedUser(req) {
  const supabase = getSupabaseAdmin();
  const token = getBearerToken(req);

  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  if (userError || !userData || !userData.user) {
    throw new HttpError(401, 'Administrator sign-in is required.');
  }

  const user = userData.user;
  return {
    userId: user.id,
    email: normalizeEmail(user.email),
    rawUser: user,
  };
}

async function loadAdminProfile(supabase, userId) {
  const { data: profile, error: profileError } = await supabase
    .from('admin_profiles')
    .select('user_id, username, active, role, created_at, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (profileError) throw new HttpError(500, 'Unable to verify administrator access.');
  if (!profile || profile.active !== true) {
    throw new HttpError(403, 'This account does not have administrator access.');
  }
  if (profile.role !== 'owner' && profile.role !== 'admin') {
    throw new HttpError(403, 'This account does not have a valid administrator role.');
  }

  return {
    userId: profile.user_id,
    username: typeof profile.username === 'string' ? profile.username : '',
    role: profile.role,
    isOwner: profile.role === 'owner',
    createdAt: profile.created_at || null,
    updatedAt: profile.updated_at || null,
  };
}

async function requireAdmin(req, options = {}) {
  const auth = await getAuthenticatedUser(req);
  const supabase = getSupabaseAdmin();
  const profile = await loadAdminProfile(supabase, auth.userId);

  if (options.requireOwner && !profile.isOwner) {
    throw new HttpError(403, 'Only the platform owner can perform this action.');
  }

  return { ...auth, ...profile };
}

function authError(error, fallback) {
  const message = error && typeof error.message === 'string' && error.message.trim()
    ? error.message.trim().slice(0, 200)
    : fallback;
  return new HttpError(502, `${fallback} ${message}`);
}

async function listAuthUsers(supabase) {
  const users = [];
  for (let page = 1; page <= MAX_AUTH_USER_PAGES; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page,
      perPage: AUTH_USER_PAGE_SIZE,
    });
    if (error) throw authError(error, 'Unable to inspect Supabase Auth users.');

    const rows = Array.isArray(data && data.users) ? data.users : [];
    users.push(...rows);
    if (rows.length < AUTH_USER_PAGE_SIZE) break;
  }
  return users;
}

async function findAuthUserByEmail(supabase, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const users = await listAuthUsers(supabase);
  return users.find((user) => normalizeEmail(user.email) === normalized) || null;
}

async function getAuthUserById(supabase, userId) {
  const { data, error } = await supabase.auth.admin.getUserById(userId);
  if (error) return null;
  return (data && data.user) || data || null;
}

/**
 * Supabase Auth sends the actual email. New addresses use the invite flow;
 * existing, previously revoked users receive a passwordless sign-in link with
 * shouldCreateUser disabled, so no public signup path is introduced.
 */
async function sendAdminAuthLink(supabase, email, token) {
  const normalized = requireEmail(email);
  const redirectTo = inviteRedirectUrl(token);
  const existing = await findAuthUserByEmail(supabase, normalized);

  if (existing) {
    const { error } = await supabase.auth.signInWithOtp({
      email: normalized,
      options: { shouldCreateUser: false, emailRedirectTo: redirectTo },
    });
    if (error) throw authError(error, 'Supabase Auth could not send the administrator sign-in link.');
    return 'magic_link';
  }

  // Create the invited user and get the link WITHOUT Supabase sending its own email.
  const { data, error } = await supabase.auth.admin.generateLink({
    type: 'invite',
    email: normalized,
    options: { redirectTo },
  });
  if (error) throw authError(error, 'Supabase Auth could not create the administrator invitation.');

  const link = data && data.properties && data.properties.action_link;
  if (!link) throw new HttpError(503, 'Supabase Auth did not return an invitation link.');

  // Send the Yehonam-branded invitation from support@yehonam.com.
  const { sendAdminInviteEmail } = require('./email');
  await sendAdminInviteEmail(normalized, link);
  return 'invite';
}

function getStripeClient(key, label) {
  if (!key || !isStripeKeyAllowed(key)) {
    throw new HttpError(503, `${label} is not configured.`);
  }

  if (!stripeClients.has(key)) {
    try {
      stripeClients.set(key, require('stripe')(key));
    } catch {
      throw new HttpError(503, 'Stripe client dependency is unavailable.');
    }
  }

  return stripeClients.get(key);
}

function getStripeRead() {
  const key = process.env.STRIPE_SECRET_KEY
    && process.env.STRIPE_SECRET_KEY.trim();

  return getStripeClient(key, 'Stripe read access');
}

function getStripeAdminWrite() {
  const key = process.env.STRIPE_ADMIN_SECRET_KEY
    && process.env.STRIPE_ADMIN_SECRET_KEY.trim();

  if (!key) {
    throw new HttpError(
      503,
      'Stripe admin writes are not configured. Add STRIPE_ADMIN_SECRET_KEY as a server-only Preview variable.',
    );
  }

  return getStripeClient(key, 'Stripe admin write access');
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
  if (error && error.code === '42501') return new HttpError(403, 'Only the platform owner can perform this action.');
  if (error && error.code === '23514') {
    return new HttpError(409, 'The change was rejected by a database rule (for example, stock cannot go below zero).');
  }
  if (error && error.code === '22023') {
    return new HttpError(400, typeof error.message === 'string' ? error.message : 'The request is invalid.');
  }
  if (error && error.code === 'P0002') return new HttpError(404, 'Record not found.');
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

async function adminHandler(req, res, handler, methods = ['GET'], options = {}) {
  try {
    const method = String(req.method || 'GET').toUpperCase();
    if (!methods.includes(method)) {
      res.setHeader('Allow', methods.join(', '));
      throw new HttpError(405, 'Method not allowed.');
    }

    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      assertSameOrigin(req);
    }

    const authMode = options.authMode || 'admin';
    const auth = authMode === 'authenticated'
      ? await getAuthenticatedUser(req)
      : await requireAdmin(req, { requireOwner: authMode === 'owner' });

    const body = method === 'GET' || method === 'HEAD' ? {} : await readJson(req);
    const query = req.query && typeof req.query === 'object' ? req.query : {};
    await handler(req, res, { admin: auth, auth, body, query, method });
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
  INVITE_TOKEN_RE,
  INVITE_TTL_MINUTES,
  INVITE_TTL_MS,
  OWNERSHIP_CONFIRMATION,
  UUID_RE,
  adminHandler,
  assertSameOrigin,
  createInviteToken,
  databaseError,
  findAuthUserByEmail,
  first,
  getAdminClient: getSupabaseAdmin,
  getAuthUserById,
  getStripeAdminWrite,
  getStripeRead,
  hashInviteToken,
  inviteRedirectUrl,
  isoFromUnix,
  listAll,
  listAuthUsers,
  mapAdminProduct,
  normalizeEmail,
  readJson,
  requireEmail,
  requireInviteToken,
  requireUuid,
  safeString,
  safeUrl,
  sendAdminAuthLink,
  sendJson,
  strictInteger,
  usernameFromEmail,
};
