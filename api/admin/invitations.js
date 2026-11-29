/**
 * /api/admin/invitations — owner-only administrator invitations.
 *
 * POST   creates a hashed, expiring invitation and asks Supabase Auth to email
 *        a secure link directly to the intended address. The service role key
 *        and the raw invitation token never reach the browser.
 * GET    lists invitations with their effective status.
 * PATCH  revokes or expires an unresolved invitation.
 */

const {
  DEFAULT_INVITE_HOURS,
  HttpError,
  MAX_INVITE_HOURS,
  adminHandler,
  createInviteToken,
  databaseError,
  findAuthUserByEmail,
  first,
  getAdminClient,
  getAuthUserById,
  inviteRedirectUrl,
  normalizeEmail,
  requireEmail,
  requireUuid,
  safeString,
  sendAdminAuthLink,
  sendJson,
  strictInteger,
  usernameFromEmail,
} = require('../../lib/admin-api');

const COLUMNS = 'id, email, status, expires_at, invited_by, accepted_at, revoked_at, created_at, updated_at';

function effectiveStatus(row) {
  if (row.status === 'pending' && new Date(row.expires_at).getTime() <= Date.now()) return 'expired';
  return row.status;
}

async function mapInvitation(supabase, row, knownEmail = '') {
  let invitedByEmail = knownEmail;
  if (!invitedByEmail) {
    const inviter = await getAuthUserById(supabase, row.invited_by);
    invitedByEmail = normalizeEmail(inviter && inviter.email);
  }

  return {
    id: row.id,
    email: normalizeEmail(row.email),
    status: effectiveStatus(row),
    expiresAt: row.expires_at,
    invitedByEmail,
    acceptedAt: row.accepted_at || null,
    revokedAt: row.revoked_at || null,
    createdAt: row.created_at || null,
  };
}

function parseExpiry(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_INVITE_HOURS;
  const hours = strictInteger(value);
  if (hours === null || hours < 1 || hours > MAX_INVITE_HOURS) {
    throw new HttpError(400, `Invitation expiry must be between 1 and ${MAX_INVITE_HOURS} hours.`);
  }
  return hours;
}

async function expireStalePendingInvitations(supabase, email) {
  const { data, error } = await supabase
    .from('admin_invitations')
    .select('id, expires_at')
    .eq('email', email)
    .eq('status', 'pending');

  if (error) throw databaseError(error);

  for (const row of data || []) {
    if (new Date(row.expires_at).getTime() > Date.now()) continue;
    const { error: updateError } = await supabase
      .from('admin_invitations')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('status', 'pending');
    if (updateError) throw databaseError(updateError);
  }
}

async function assertInvitableEmail(supabase, email) {
  const existingUser = await findAuthUserByEmail(supabase, email);
  if (existingUser) {
    const { data: profile, error } = await supabase
      .from('admin_profiles')
      .select('active')
      .eq('user_id', existingUser.id)
      .maybeSingle();
    if (error) throw databaseError(error);
    if (profile && profile.active === true) {
      throw new HttpError(409, 'This account already has administrator access.');
    }
  }

  await expireStalePendingInvitations(supabase, email);
  const { data: pending, error } = await supabase
    .from('admin_invitations')
    .select('id')
    .eq('email', email)
    .eq('status', 'pending');

  if (error) throw databaseError(error);
  if ((pending || []).length > 0) {
    throw new HttpError(409, 'An unresolved invitation already exists for this address.');
  }
}

async function handle(req, res, { admin, body, query, method }) {
  const supabase = getAdminClient();

  if (method === 'GET') {
    const { data, error } = await supabase
      .from('admin_invitations')
      .select(COLUMNS)
      .order('created_at', { ascending: false });

    if (error) throw databaseError(error);

    const rows = data || [];
    const invitations = await Promise.all(
      rows.map((row) => mapInvitation(supabase, row, row.invited_by === admin.userId ? admin.email : '')),
    );
    return sendJson(res, 200, invitations);
  }

  if (method === 'POST') {
    const email = requireEmail(body.email, 'Invitation email address');
    const hours = parseExpiry(body.expiresInHours);
    await assertInvitableEmail(supabase, email);

    const { token, tokenHash } = createInviteToken();
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

    const { data, error } = await supabase
      .from('admin_invitations')
      .insert({
        email,
        token_hash: tokenHash,
        status: 'pending',
        expires_at: expiresAt,
        invited_by: admin.userId,
      })
      .select(COLUMNS)
      .single();

    if (error) throw databaseError(error);

    try {
      await sendAdminAuthLink(supabase, email, token);
    } catch (sendError) {
      await supabase
        .from('admin_invitations')
        .update({ status: 'failed', updated_at: new Date().toISOString() })
        .eq('id', data.id);
      throw sendError;
    }

    return sendJson(res, 201, await mapInvitation(supabase, data, admin.email));
  }

  const id = requireUuid(safeString(first(query.id) || body.id, 80), 'invitation ID');
  const { data: invitation, error: lookupError } = await supabase
    .from('admin_invitations')
    .select(COLUMNS)
    .eq('id', id)
    .maybeSingle();

  if (lookupError) throw databaseError(lookupError);
  if (!invitation) throw new HttpError(404, 'Invitation not found.');

  if (effectiveStatus(invitation) === 'expired') {
    const { data, error } = await supabase
      .from('admin_invitations')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', id)
      .select(COLUMNS)
      .single();
    if (error) throw databaseError(error);
    return sendJson(res, 200, await mapInvitation(supabase, data, admin.email));
  }

  if (invitation.status !== 'pending') {
    throw new HttpError(409, 'Only pending invitations can be revoked.');
  }

  const { data, error } = await supabase
    .from('admin_invitations')
    .update({
      status: 'revoked',
      revoked_by: admin.userId,
      revoked_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select(COLUMNS)
    .single();

  if (error) throw databaseError(error);
  return sendJson(res, 200, await mapInvitation(supabase, data, admin.email));
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET', 'POST', 'PATCH'], { authMode: 'owner' });
