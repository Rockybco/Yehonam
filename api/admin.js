/**
 * /api/admin — single admin serverless function entry point.
 *
 * Vercel rewrites /api/admin/:path* to this function. The dispatcher resolves
 * the original admin route path from an explicit rewrite query param, Vercel
 * original-path headers, or req.url fallback, then delegates to the existing
 * handler modules without changing their business logic.
 */

const { sendJson } = require('../lib/admin-api');

const ROUTES = new Map([
  ['session', require('../lib/admin/handlers/session')],
  ['products', require('../lib/admin/handlers/products')],
  ['categories', require('../lib/admin/handlers/categories')],
  ['orders', require('../lib/admin/handlers/orders')],
  ['inventory', require('../lib/admin/handlers/inventory')],
  ['inventory-movements', require('../lib/admin/handlers/inventory-movements')],
  ['settings', require('../lib/admin/handlers/settings')],
  ['profile', require('../lib/admin/handlers/profile')],
  ['product-image', require('../lib/admin/handlers/product-image')],
  ['administrators', require('../lib/admin/handlers/administrators')],
  ['invitations', require('../lib/admin/handlers/invitations')],
  ['invitations/accept', require('../lib/admin/handlers/invitations/accept')],
  ['password-reset', require('../lib/admin/handlers/password-reset')],
  ['ownership', require('../lib/admin/handlers/ownership')],
  ['statements', require('../lib/admin/handlers/statements')],
  ['homepage', require('../lib/admin/handlers/homepage')],
]);

function normalizePath(value) {
  const segments = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return segments
    .flatMap((segment) => String(segment).split('/'))
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join('/');
}

function firstHeader(req, name) {
  const headers = req && req.headers ? req.headers : {};
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function pathFromAdminPathname(pathname) {
  const value = typeof pathname === 'string' ? pathname : '';
  const match = value.match(/^\/api\/admin\/?(.*)$/);
  return normalizePath(match ? match[1] : '');
}

function routePath(req) {
  const query = req && req.query && typeof req.query === 'object' ? req.query : {};

  // Explicit rewrite param (preferred). Vercel rewrites should pass the
  // original subpath here so routing does not depend on req.url behavior.
  const fromRewriteParam = normalizePath(
    query.__admin_path ?? query['__admin_path'] ?? query.path,
  );
  if (fromRewriteParam) return fromRewriteParam;

  // Vercel may expose the original path in headers on rewritten requests.
  const originalHeader = firstHeader(req, 'x-vercel-original-path') || firstHeader(req, 'x-original-url');
  if (typeof originalHeader === 'string' && originalHeader) {
    try {
      const url = new URL(originalHeader, 'http://localhost');
      const fromHeader = pathFromAdminPathname(url.pathname);
      if (fromHeader) return fromHeader;
    } catch {
      const fromHeader = pathFromAdminPathname(originalHeader);
      if (fromHeader) return fromHeader;
    }
  }

  const rawUrl = typeof req?.url === 'string' ? req.url : '';
  try {
    const url = new URL(rawUrl, 'http://localhost');
    return pathFromAdminPathname(url.pathname);
  } catch {
    return '';
  }
}

module.exports = async function adminApi(req, res) {
  const path = routePath(req);
  if (!path) {
    return sendJson(res, 404, { error: 'Admin endpoint not found.' });
  }

  const handler = ROUTES.get(path);
  if (!handler) {
    return sendJson(res, 404, { error: 'Admin endpoint not found.' });
  }

  return handler(req, res);
};

module.exports.ROUTES = ROUTES;
module.exports.routePath = routePath;
