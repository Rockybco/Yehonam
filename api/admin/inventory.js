/**
 * /api/admin/inventory — manual stock adjustments.
 *
 * The SQL function adjust_inventory locks the row, records a movement and
 * updates the quantity atomically. Stripe is not written by this route.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  getAdminClient,
  safeString,
  sendJson,
  strictInteger,
} = require('../../lib/admin-api');

const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;
const MOVEMENT_TYPES = ['manual_adjustment', 'correction'];

async function handle(req, res, { admin, body }) {
  const supabase = getAdminClient();
  const productId = safeString(body.productId, 100);
  if (!PRODUCT_ID_RE.test(productId)) throw new HttpError(400, 'A valid Stripe product id is required.');

  const change = strictInteger(body.change);
  if (change === null || change === 0) {
    throw new HttpError(400, 'Change must be a non-zero whole number.');
  }

  const reason = safeString(body.reason, 200);
  if (reason.length < 3) throw new HttpError(400, 'Add a short reason for this adjustment.');

  const movementType = body.movementType === undefined
    ? 'manual_adjustment'
    : safeString(body.movementType, 40);
  if (!MOVEMENT_TYPES.includes(movementType)) {
    throw new HttpError(400, 'Choose a valid movement type.');
  }

  const existing = await supabase
    .from('product_metadata')
    .select('stripe_product_id')
    .eq('stripe_product_id', productId)
    .maybeSingle();

  if (existing.error) throw databaseError(existing.error);
  if (!existing.data) throw new HttpError(404, 'Product metadata not found.');

  const { data, error } = await supabase.rpc('adjust_inventory', {
    p_stripe_product_id: productId,
    p_change: change,
    p_reason: reason,
    p_movement_type: movementType,
    p_admin_user_id: admin.userId,
  });

  if (error) throw databaseError(error);
  const row = Array.isArray(data) ? data[0] : data;
  const quantity = row && Number.isInteger(row.quantity_on_hand) ? row.quantity_on_hand : null;
  if (quantity === null || quantity < 0) {
    throw new HttpError(500, 'Inventory adjustment returned an invalid quantity.');
  }

  return sendJson(res, 200, { quantityOnHand: quantity });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['POST']);
