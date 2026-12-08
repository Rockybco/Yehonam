/**
 * Stripe key and deployment-environment guard.
 *
 * A live Stripe key must never run outside Production. Vercel sets VERCEL_ENV
 * to 'production', 'preview' or 'development'; it is unset on a laptop or in
 * the test runner (treated as 'local').
 *
 *   production            live or test key accepted. A test key logs a warning,
 *                         because customers could not pay on a live site.
 *   preview / development / local
 *                         a live key (sk_live_ or rk_live_) is refused.
 *
 * Callers treat a refused key exactly like a missing key (the endpoint answers
 * "not configured"), so a mistaken Preview variable fails closed instead of
 * charging real cards.
 */

const LIVE_KEY_RE = /^(sk|rk)_live_/;
const TEST_KEY_RE = /^(sk|rk)_test_/;

const warned = new Set();

function deploymentEnvironment() {
  const value = typeof process.env.VERCEL_ENV === 'string' ? process.env.VERCEL_ENV.trim() : '';
  return value || 'local';
}

/**
 * Returns { allowed, environment, mode } for a key.
 * mode is 'live', 'test' or 'unknown' (for example a restricted key with an
 * unrecognised prefix, or a placeholder in unit tests).
 */
function inspectStripeKey(key, environment = deploymentEnvironment()) {
  const value = typeof key === 'string' ? key.trim() : '';
  const mode = LIVE_KEY_RE.test(value) ? 'live' : TEST_KEY_RE.test(value) ? 'test' : 'unknown';
  const allowed = !(mode === 'live' && environment !== 'production');
  return { allowed, environment, mode };
}

/** True when the key may be used here. Logs once per reason (never the key). */
function isStripeKeyAllowed(key) {
  const result = inspectStripeKey(key);

  if (!result.allowed) {
    const marker = `refused:${result.environment}`;
    if (!warned.has(marker)) {
      warned.add(marker);
      console.error(
        `[stripe-env] A live Stripe key is configured for the "${result.environment}" environment. ` +
        'It was refused. Use a test-mode key (sk_test_ or rk_test_) outside Production.'
      );
    }
    return false;
  }

  if (result.environment === 'production' && result.mode === 'test') {
    const marker = 'production-test-key';
    if (!warned.has(marker)) {
      warned.add(marker);
      console.warn(
        '[stripe-env] Production is using a TEST-mode Stripe key. Real customers cannot pay. ' +
        'Switch to the live key before launch.'
      );
    }
  }

  return true;
}

module.exports = {
  deploymentEnvironment,
  inspectStripeKey,
  isStripeKeyAllowed,
};
