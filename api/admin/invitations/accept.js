/**
 * /api/admin/invitations/accept — completes an owner-issued invitation.
 *
 * This route requires a valid Supabase access token but deliberately does not
 * require an existing admin profile, because the invited user does not have one
 * until this transaction succeeds. Email ownership, status, expiry, reuse and
 * duplicate membership are all verified again on the server.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  getAdminClient,
  hashInviteToken,
  requireInviteToken,
  sendJson,
  usernameFromEmail,
} = require('../../../lib/admin-api');

const COLUMNS = 'id, email, status, expires_at, token_hash, accepted_by';

async function handle(req, res, { auth, body }) {
  const supabase = getAdminClient();
  const token = requireInviteToken(body.token || body.invite);
  const tokenHash = hashInviteToken(token);

  const { data: invitation, error: lookupError } = await supabase
    .from('admin_invitations')
    .select(COLUMNS)
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (lookupError) throw databaseError(lookupError);
  if (!invitation) throw new HttpError(403, 'This invitation is invalid.');

  if (!auth.email || auth.email !== invitation.email) {
    throw new HttpError(403, 'This invitation was issued for a different email address.');
  }

  if (invitation.status !== 'pending') {
    throw new HttpError(409, 'This invitation is no longer available.');
  }

  if (new Date(invitation.expires_at).getTime() <= Date.now()) {
    throw new HttpError(409, 'This invitation has expired.');
  }

  const username = usernameFromEmail(auth.email, auth.userId);
  const { data, error } = await supabase.rpc('accept_admin_invitation', {
    p_invitation_id: invitation.id,
    p_token_hash: tokenHash,
    p_user_id: auth.userId,
    p_email: auth.email,
    p_username: username,
  });

  if (error) {
    // A concurrent revoke/accept can win between the route's pre-check and the
    // atomic RPC. Keep that race's response safe and understandable instead of
    // leaking a generic ownership error.
    if (error.code === '42501' || error.code === 'P0002') {
      throw new HttpError(403, 'This invitation is no longer valid.');
    }
    if (error.code === '23505') {
      throw new HttpError(409, 'This invitation is no longer available.');
    }
    throw databaseError(error);
  }

  const result = Array.isArray(data) ? data[0] : data;
  return sendJson(res, 200, {
    authenticated: true,
    profile: {
      userId: auth.userId,
      username: (result && result.username) || username,
      email: auth.email,
      role: 'admin',
    },
  });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['POST'], { authMode: 'authenticated' });
