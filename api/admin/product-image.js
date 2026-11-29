/**
 * /api/admin/product-image — creates a short-lived signed upload URL for a
 * product image in Supabase Storage. The browser uploads directly with that
 * token; no service role key is ever sent to the browser.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  getAdminClient,
  safeString,
  sendJson,
} = require('../../lib/admin-api');

const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

async function handle(req, res, { body }) {
  const supabase = getAdminClient();
  const productId = safeString(body.productId, 100);
  if (!PRODUCT_ID_RE.test(productId)) throw new HttpError(400, 'A valid Stripe product id is required.');

  const contentType = safeString(body.contentType, 100).toLowerCase();
  const extension = ALLOWED_TYPES.get(contentType);
  if (!extension) throw new HttpError(400, 'Choose a JPEG, PNG, WebP or GIF image.');

  const contentLength = Number(body.contentLength);
  if (!Number.isInteger(contentLength) || contentLength <= 0 || contentLength > MAX_IMAGE_BYTES) {
    throw new HttpError(400, 'Image must be 5 MB or smaller.');
  }

  const safeName = safeString(body.fileName, 100)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 80) || `product-image.${extension}`;
  const path = `${productId}/${Date.now()}-${safeName}`;
  const bucket = safeString(process.env.SUPABASE_STORAGE_BUCKET, 100, 'product-images');

  const existing = await supabase
    .from('product_metadata')
    .select('stripe_product_id')
    .eq('stripe_product_id', productId)
    .maybeSingle();

  if (existing.error) throw databaseError(existing.error);
  if (!existing.data) throw new HttpError(404, 'Product metadata not found.');

  const signed = await supabase.storage.from(bucket).createSignedUploadUrl(path);
  if (signed.error) throw databaseError(signed.error);

  const publicResult = supabase.storage.from(bucket).getPublicUrl(path);
  const publicUrl = publicResult.data && publicResult.data.publicUrl;
  if (!publicUrl) throw new HttpError(500, 'Unable to build a public image URL.');

  return sendJson(res, 200, {
    path,
    token: signed.data.token,
    signedUrl: signed.data.signedUrl,
    publicUrl,
  });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['POST']);
