/**
 * /api/admin/settings — singleton store settings in Supabase.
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

const DEFAULTS = {
  storeName: 'Yehonam Suds, Hair & Body',
  supportEmail: '',
  defaultLowStockThreshold: 5,
};

function mapSettings(row) {
  return {
    storeName: safeString(row && row.store_name, 200, DEFAULTS.storeName),
    supportEmail: safeString(row && row.support_email, 320, DEFAULTS.supportEmail),
    defaultLowStockThreshold: row && Number.isInteger(row.default_low_stock_threshold)
      ? row.default_low_stock_threshold
      : DEFAULTS.defaultLowStockThreshold,
  };
}

async function handle(req, res, { body, method }) {
  const supabase = getAdminClient();

  if (method === 'GET') {
    const { data, error } = await supabase
      .from('store_settings')
      .select('id, store_name, support_email, default_low_stock_threshold')
      .eq('id', 1)
      .maybeSingle();

    if (error) throw databaseError(error);
    return sendJson(res, 200, mapSettings(data));
  }

  const storeName = body.storeName === undefined ? undefined : safeString(body.storeName, 200);
  const supportEmail = body.supportEmail === undefined ? undefined : safeString(body.supportEmail, 320);
  const threshold = body.defaultLowStockThreshold === undefined
    ? undefined
    : strictInteger(body.defaultLowStockThreshold);

  if (storeName !== undefined && storeName.length < 2) {
    throw new HttpError(400, 'Store name needs at least 2 characters.');
  }
  if (supportEmail !== undefined && supportEmail && !/^\S+@\S+\.\S+$/.test(supportEmail)) {
    throw new HttpError(400, 'Enter a valid support email.');
  }
  if (threshold !== undefined && (threshold === null || threshold < 0)) {
    throw new HttpError(400, 'Threshold must be a whole number, 0 or more.');
  }

  const patch = {};
  if (storeName !== undefined) patch.store_name = storeName;
  if (supportEmail !== undefined) patch.support_email = supportEmail;
  if (threshold !== undefined) patch.default_low_stock_threshold = threshold;
  if (Object.keys(patch).length === 0) throw new HttpError(400, 'No settings were supplied.');

  const { data, error } = await supabase
    .from('store_settings')
    .upsert({ id: 1, ...patch })
    .select('id, store_name, support_email, default_low_stock_threshold')
    .single();

  if (error) throw databaseError(error);
  return sendJson(res, 200, mapSettings(data));
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET', 'PATCH']);
