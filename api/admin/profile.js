/**
 * /api/admin/profile — updates the signed-in administrator's own username.
 * Email and role are controlled by Supabase Auth and invitations only.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  getAdminClient,
  safeString,
  sendJson,
} = require('../../lib/admin-api');

const USERNAME_RE = /^[A-Za-z0-9_-]{3,40}$/;

async function handle(req, res, { admin, body }) {
  const supabase = getAdminClient();
  const username = safeString(body.username, 40);
  if (!USERNAME_RE.test(username)) {
    throw new HttpError(400, 'Username must be 3–40 letters, numbers, underscores or hyphens.');
  }

  const { data, error } = await supabase
    .from('admin_profiles')
    .update({ username, updated_at: new Date().toISOString() })
    .eq('user_id', admin.userId)
    .select('user_id, username, role, active')
    .maybeSingle();

  if (error) throw databaseError(error);
  if (!data) throw new HttpError(404, 'Administrator profile not found.');

  return sendJson(res, 200, {
    userId: data.user_id,
    username: data.username,
    email: admin.email,
    role: data.role,
  });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['PATCH']);
