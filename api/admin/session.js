/**
 * /api/admin/session — server-side authorization check for the signed-in user.
 * A valid Supabase token is not enough; admin_profiles must mark it active.
 */

const { adminHandler, sendJson } = require('../../lib/admin-api');

async function handle(req, res, { admin }) {
  return sendJson(res, 200, {
    authenticated: true,
    configured: true,
    profile: {
      userId: admin.userId,
      username: admin.username,
      email: admin.email,
      role: admin.role,
      isOwner: admin.isOwner,
    },
  });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET']);
