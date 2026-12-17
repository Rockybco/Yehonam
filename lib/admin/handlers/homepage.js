/**
 * /api/admin/homepage — owner-only.
 * POST { action: 'upload-url', fileName, contentType, contentLength }
 *   -> signed upload URL for homepage-media, plus the public URL to save.
 * POST { action: 'save', type, url }  -> sets the homepage hero.
 * POST { action: 'reset' }            -> back to the default poster.
 */
const { HttpError, adminHandler, databaseError, getAdminClient, readJson, safeString, sendJson } = require('../../admin-api');

const BUCKET = 'homepage-media';
const MAX_BYTES = 50 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/webm'];
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };

async function handle(req, res, { admin, body }) {
  const supabase = getAdminClient();
  const action = safeString(body.action, 20);

  if (action === 'upload-url') {
    const contentType = safeString(body.contentType, 40);
    const contentLength = Number(body.contentLength);
    if (![...IMAGE_TYPES, ...VIDEO_TYPES].includes(contentType)) {
      throw new HttpError(400, 'Choose a JPG, PNG, WebP, MP4 or WebM file.');
    }
    if (!Number.isInteger(contentLength) || contentLength <= 0 || contentLength > MAX_BYTES) {
      throw new HttpError(400, 'The file must be 50 MB or smaller.');
    }
    const path = `hero/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${EXTENSIONS[contentType]}`;
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error) throw databaseError(error);
    const { data: pub } = supabase.storage.from(BUCKET).getPublicUrl(path);
    return sendJson(res, 200, {
      path,
      token: data.token,
      signedUrl: data.signedUrl,
      publicUrl: pub.publicUrl,
      type: IMAGE_TYPES.includes(contentType) ? 'image' : 'video',
    });
  }

  if (action === 'save') {
    const type = safeString(body.type, 10);
    const url = safeString(body.url, 1000);
    if (!['image', 'video'].includes(type)) throw new HttpError(400, 'Type must be image or video.');
    if (!/^https:\/\//.test(url) || !url.includes(`/storage/v1/object/public/${BUCKET}/`)) {
      throw new HttpError(400, 'The media URL must come from the homepage media bucket.');
    }
    const { error } = await supabase
      .from('site_settings')
      .upsert({ key: 'homepage_hero', value: { type, url }, updated_at: new Date().toISOString(), updated_by: admin.userId });
    if (error) throw databaseError(error);
    return sendJson(res, 200, { hero: { type, url } });
  }

  if (action === 'reset') {
    const { error } = await supabase
      .from('site_settings')
      .upsert({ key: 'homepage_hero', value: { type: 'default' }, updated_at: new Date().toISOString(), updated_by: admin.userId });
    if (error) throw databaseError(error);
    return sendJson(res, 200, { hero: { type: 'default' } });
  }

  throw new HttpError(400, 'Unknown homepage action.');
}

module.exports = (req, res) => adminHandler(req, res, handle, ['POST'], { authMode: 'owner' });