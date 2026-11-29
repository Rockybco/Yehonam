/**
 * /api/admin/invites — invite-only administrator provisioning.
 *
 * Supabase Auth sends the invitation through Resend SMTP. This route never
 * creates a public signup path and never returns an invitation token to the UI.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  getAdminClient,
  safeString,
  sendJson,
} = require('../../lib/admin-api');

const EMAIL_RE = /^\S+@\S+\.\S+$/;
const USERNAME_RE = /^[A-Za-z0-9_-]{3,40}$/;

async function handle(req, res, { admin, body }) {
  const supabase = getAdminClient();
  const email = safeString(body.email, 320).toLowerCase();
  const username = safeString(body.username, 40);

  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (!USERNAME_RE.test(username)) {
    throw new HttpError(400, 'Username must be 3–40 letters, numbers, underscores or hyphens.');
  }

  const siteUrl = safeString(process.env.SITE_URL, 300);
  if (!/^https?:\/\//i.test(siteUrl)) {
    throw new HttpError(503, 'Admin invitations require SITE_URL to be configured.');
  }

  const redirectTo = `${siteUrl.replace(/\/$/, '')}/admin/accept-invite`;
  const invite = await supabase.auth.admin.inviteUserByEmail(email, {
    redirectTo,
    data: { username, invited_by: admin.userId },
  });

  if (invite.error) throw databaseError(invite.error);
  const invitedUser = invite.data && invite.data.user;
  if (!invitedUser || !invitedUser.id) {
    throw new HttpError(500, 'Supabase did not return an invited user.');
  }

  const profile = await supabase
    .from('admin_profiles')
    .upsert(
      {
        user_id: invitedUser.id,
        username,
        role: 'admin',
        active: true,
      },
      { onConflict: 'user_id' },
    )
    .select('user_id, username, role, active')
    .single();

  if (profile.error) {
    // Avoid leaving an unprovisioned invite hanging if profile creation fails.
    try {
      await supabase.auth.admin.deleteUser(invitedUser.id);
    } catch (rollbackError) {
      console.error('[admin-invite] rollback failed', rollbackError && rollbackError.message ? rollbackError.message : 'unknown');
    }
    throw databaseError(profile.error);
  }

  return sendJson(res, 201, { email, username, role: 'admin' });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['POST']);
