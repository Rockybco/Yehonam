/**
 * /api/admin/administrators — owner-only administrator membership.
 *
 * GET    lists active and revoked administrators with verified Auth emails.
 * DELETE revokes a non-owner administrator. The SQL function verifies the
 *        actor's owner role and makes the change atomically, so revoked users
 *        lose access on their very next API request.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  first,
  getAdminClient,
  getAuthUserById,
  normalizeEmail,
  requireUuid,
  safeString,
  sendJson,
} = require('../../lib/admin-api');

const COLUMNS = 'user_id, username, active, role, created_at, updated_at';

async function emailForUser(supabase, userId) {
  const user = await getAuthUserById(supabase, userId);
  return normalizeEmail(user && user.email);
}

async function handle(req, res, { admin, body, query, method }) {
  const supabase = getAdminClient();

  if (method === 'GET') {
    const { data, error } = await supabase
      .from('admin_profiles')
      .select(COLUMNS)
      .order('username', { ascending: true });

    if (error) throw databaseError(error);

    const rows = data || [];
    const administrators = await Promise.all(rows.map(async (row) => ({
      userId: row.user_id,
      username: safeString(row.username, 40, 'Administrator'),
      email: await emailForUser(supabase, row.user_id),
      role: row.role === 'owner' ? 'owner' : 'admin',
      active: row.active === true,
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null,
    })));

    return sendJson(res, 200, administrators);
  }

  const userId = requireUuid(safeString(first(query.userId) || body.userId, 80), 'administrator ID');
  if (userId === admin.userId) {
    throw new HttpError(400, 'The owner account cannot revoke itself. Transfer ownership first.');
  }

  const email = await emailForUser(supabase, userId);
  const { error } = await supabase.rpc('revoke_admin_membership', {
    p_actor_id: admin.userId,
    p_user_id: userId,
    p_email: email || null,
  });

  if (error) throw databaseError(error);
  return sendJson(res, 200, { userId, active: false });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET', 'DELETE'], { authMode: 'owner' });
