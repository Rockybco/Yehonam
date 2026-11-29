/**
 * /api/admin/ownership — owner-only ownership transfer and audit history.
 *
 * POST requires the exact server-side confirmation phrase in addition to an
 * authenticated active owner. The database function performs the demotion,
 * promotion and history insert atomically under a single-active-owner index.
 */

const {
  HttpError,
  OWNERSHIP_CONFIRMATION,
  adminHandler,
  databaseError,
  getAdminClient,
  getAuthUserById,
  normalizeEmail,
  requireUuid,
  safeString,
  sendJson,
} = require('../../lib/admin-api');

const HISTORY_COLUMNS = 'id, from_user_id, to_user_id, from_email, to_email, keep_previous_owner, note, created_at';

function mapHistory(row) {
  return {
    id: row.id,
    fromUserId: row.from_user_id,
    toUserId: row.to_user_id,
    fromEmail: normalizeEmail(row.from_email),
    toEmail: normalizeEmail(row.to_email),
    previousOwnerActive: row.keep_previous_owner === true,
    note: safeString(row.note, 280),
    createdAt: row.created_at || null,
  };
}

async function handle(req, res, { admin, body, method }) {
  const supabase = getAdminClient();

  if (method === 'GET') {
    const { data, error } = await supabase
      .from('admin_ownership_transfers')
      .select(HISTORY_COLUMNS)
      .order('created_at', { ascending: false });

    if (error) throw databaseError(error);
    return sendJson(res, 200, (data || []).map(mapHistory));
  }

  const confirmation = safeString(body.confirmation, 60);
  if (confirmation !== OWNERSHIP_CONFIRMATION) {
    throw new HttpError(400, 'Ownership transfer requires explicit confirmation.');
  }

  const toUserId = requireUuid(safeString(body.userId || body.toUserId, 80), 'recipient administrator');
  if (toUserId === admin.userId) {
    throw new HttpError(400, 'Choose a different active administrator as the recipient.');
  }

  const recipient = await getAuthUserById(supabase, toUserId);
  const recipientEmail = normalizeEmail(recipient && recipient.email);
  if (!recipient || !recipientEmail) {
    throw new HttpError(404, 'The recipient administrator account was not found.');
  }

  const { data: profile, error: profileError } = await supabase
    .from('admin_profiles')
    .select('active, role')
    .eq('user_id', toUserId)
    .maybeSingle();

  if (profileError) throw databaseError(profileError);
  if (!profile || profile.active !== true || profile.role !== 'admin') {
    throw new HttpError(409, 'The recipient must be an active administrator.');
  }

  const keepPreviousOwner = body.keepPreviousOwner === true;
  const note = safeString(body.note, 280);
  const { data, error } = await supabase.rpc('transfer_admin_ownership', {
    p_actor_id: admin.userId,
    p_from_user_id: admin.userId,
    p_to_user_id: toUserId,
    p_from_email: admin.email,
    p_to_email: recipientEmail,
    p_keep_previous_owner: keepPreviousOwner,
    p_note: note,
  });

  if (error) throw databaseError(error);
  const result = Array.isArray(data) ? data[0] : data;

  return sendJson(res, 200, {
    fromUserId: admin.userId,
    toUserId,
    previousOwnerActive: keepPreviousOwner,
    applied: Boolean(result),
  });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET', 'POST'], { authMode: 'owner' });
