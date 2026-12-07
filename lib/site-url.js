/**
 * Public origin helpers for the admin API, kept separate per environment.
 *
 * Production   : SITE_URL (the canonical domain). VERCEL_PROJECT_PRODUCTION_URL
 *                is also accepted as an allowed origin.
 * Preview      : the deployment's own origin (VERCEL_URL), plus the branch alias
 *                (VERCEL_BRANCH_URL). SITE_URL is ignored on purpose so a
 *                Preview can never send invitation links to Production.
 * Dev / local  : SITE_URL.
 *
 * Checkout success and cancel URLs are built separately in api/create-checkout.js.
 */

function envString(name) {
  const value = process.env[name];
  return typeof value === 'string' ? value.trim() : '';
}

function originOf(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function httpsOriginFromHost(host) {
  const value = typeof host === 'string' ? host.trim() : '';
  if (!value || /[\/\s?#@]/.test(value)) return null;
  return originOf(`https://${value}`);
}

function environment() {
  return envString('VERCEL_ENV') || 'local';
}

/** The origin used in invitation and sign-in links, or null when unavailable. */
function adminSiteOrigin() {
  const env = environment();
  if (env === 'preview') return httpsOriginFromHost(envString('VERCEL_URL'));
  return originOf(envString('SITE_URL'));
}

/** Origins allowed to make state-changing admin requests. */
function allowedAdminOrigins() {
  const env = environment();
  const list = [];

  if (env === 'preview') {
    list.push(httpsOriginFromHost(envString('VERCEL_URL')));
    list.push(httpsOriginFromHost(envString('VERCEL_BRANCH_URL')));
  } else {
    list.push(originOf(envString('SITE_URL')));
    list.push(httpsOriginFromHost(envString('VERCEL_URL')));
    if (env === 'production') {
      list.push(httpsOriginFromHost(envString('VERCEL_PROJECT_PRODUCTION_URL')));
    }
  }

  return [...new Set(list.filter(Boolean))];
}

module.exports = { adminSiteOrigin, allowedAdminOrigins };
