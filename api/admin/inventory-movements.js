/**
 * /api/admin/inventory-movements — read-only stock movement history.
 * Each row records previous quantity, new quantity, reason and timestamp.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  first,
  getAdminClient,
  safeString,
  sendJson,
} = require('../../lib/admin-api');

const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;

function mapMovement(row) {
  return {
    id: row.id,
    productId: row.product_id,
    productName: safeString(row.product_name, 200, ''),
    previousQuantity: Number.isInteger(row.previous_quantity) ? row.previous_quantity : 0,
    newQuantity: Number.isInteger(row.new_quantity) ? row.new_quantity : 0,
    change: Number.isInteger(row.change) ? row.change : 0,
    reason: safeString(row.reason, 200),
    movementType: safeString(row.movement_type, 40, 'manual_adjustment'),
    createdAt: row.created_at || new Date(0).toISOString(),
  };
}

async function handle(req, res, { query }) {
  const supabase = getAdminClient();
  const productId = safeString(first(query.productId), 100);
  if (productId && !PRODUCT_ID_RE.test(productId)) {
    throw new HttpError(400, 'A valid Stripe product id is required.');
  }

  let dbQuery = supabase
    .from('admin_inventory_movements')
    .select('id, product_id, product_name, previous_quantity, new_quantity, change, reason, movement_type, created_at')
    .order('created_at', { ascending: false })
    .limit(200);

  if (productId) dbQuery = dbQuery.eq('product_id', productId);

  const { data, error } = await dbQuery;
  if (error) throw databaseError(error);

  return sendJson(res, 200, (data || []).map(mapMovement));
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET']);
