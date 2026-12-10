/**
 * POST /api/admin/password-reset — public, rate-limited recovery for existing
 * active administrators. Always answers the same way, so it never reveals
 * whether an address has an account.
 */
const {
  HttpError,
  findAuthUserByEmail,
  getAdminClient,
  normalizeEmail,
  readJson,
  sendJson,
} = require('../../admin-api');
const { adminSiteOrigin } = require('../../site-url');
const { sendPasswordResetEmail } = require('../../email');

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_EMAIL = 3;
const attempts = new Map();

function tooMany(email) {
  const now = Date.now();
  const recent = (attempts.get(email) || []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  attempts.set(email, recent);
  return recent.length > MAX_PER_EMAIL;
}

const GENERIC = { ok: true, message: 'If that address belongs to an administrator, a recovery link is on its way.' };

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  try {
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    if (!email) return sendJson(res, 200, GENERIC);
    if (tooMany(email)) return sendJson(res, 200, GENERIC);

    const supabase = getAdminClient();
    const user = await findAuthUserByEmail(supabase, email);
    if (!user) return sendJson(res, 200, GENERIC);

    const { data: profile } = await supabase
      .from('admin_profiles')
      .select('active')
      .eq('user_id', user.id)
      .maybeSingle();
    if (!profile || profile.active !== true) return sendJson(res, 200, GENERIC);

    const origin = adminSiteOrigin();
    if (!origin) throw new HttpError(503, 'Site URL is not configured.');
    const redirectTo = `${origin}/admin/reset-password`;

    const { data, error } = await supabase.auth.admin.generateLink({
      type: 'recovery',
      email,
      options: { redirectTo },
    });
    if (error) return sendJson(res, 200, GENERIC);

    const link = data && data.properties && data.properties.action_link;
    if (link) await sendPasswordResetEmail(email, link);

    return sendJson(res, 200, GENERIC);
  } catch (error) {
    if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
    console.error('[password-reset] failed', error && error.message ? error.message : 'unknown');
    return sendJson(res, 200, GENERIC);
  }
};