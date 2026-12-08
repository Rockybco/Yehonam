/**
 * /api/admin/categories - category CRUD in Supabase.
 * Category changes do not write to Stripe or change live storefront prices.
 * The slug is the storefront key copied into Stripe product metadata. It is
 * set once at creation and cannot be changed afterwards.
 */

const {
  adminHandler,
  databaseError,
  HttpError,
  first,
  getAdminClient,
  safeString,
  sendJson,
  strictInteger,
} = require('../../admin-api');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const COLUMNS = 'id, name, slug, description, active, display_order';

function mapCategory(row) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description || '',
    active: row.active === true,
    displayOrder: Number.isInteger(row.display_order) ? row.display_order : 999,
  };
}

function validateCategory(body, partial = false) {
  const id = safeString(body.id, 60);
  // New categories have no id until the database creates one. Empty strings
  // from the client form are treated as "not supplied" for both create/update.
  if (body.id !== undefined && body.id !== '' && !UUID_RE.test(id)) {
    throw new HttpError(400, 'A valid category id is required.');
  }

  const name = partial && body.name === undefined ? undefined : safeString(body.name, 100);
  if (name !== undefined && name.length < 2) {
    throw new HttpError(400, 'Category name needs at least 2 characters.');
  }

  // Reject an over-long slug instead of silently cutting it to 40 characters
  // (the database also enforces 40, and a silently altered key would no longer
  // match the storefront filter).
  if (typeof body.slug === 'string' && body.slug.trim().length > 40) {
    throw new HttpError(400, 'Slug must be 40 characters or fewer.');
  }
  const slug = body.slug === undefined ? undefined : safeString(body.slug, 40).toLowerCase();
  if (slug !== undefined && !SLUG_RE.test(slug)) {
    throw new HttpError(
      400,
      'Slug may contain only lowercase letters and numbers, separated by hyphens. Example: haircare.',
    );
  }

  const description = body.description === undefined ? undefined : safeString(body.description, 1000);
  const active = body.active === undefined ? undefined : body.active === true;
  const displayOrder = body.displayOrder === undefined
    ? undefined
    : strictInteger(body.displayOrder);

  if (body.displayOrder !== undefined && (displayOrder === null || displayOrder < 0)) {
    throw new HttpError(400, 'Display order must be a whole number, 0 or more.');
  }

  return { id, name, slug, description, active, displayOrder };
}

async function handle(req, res, { body, query, method }) {
  const supabase = getAdminClient();

  if (method === 'GET') {
    const { data, error } = await supabase
      .from('categories')
      .select(COLUMNS)
      .order('display_order', { ascending: true })
      .order('name', { ascending: true });

    if (error) throw databaseError(error);
    return sendJson(res, 200, (data || []).map(mapCategory));
  }

  if (method === 'POST') {
    const input = validateCategory(body);
    if (!input.slug) {
      throw new HttpError(400, 'A category slug is required.');
    }

    const { data, error } = await supabase
      .from('categories')
      .insert({
        name: input.name,
        slug: input.slug,
        description: input.description || '',
        active: input.active === undefined ? true : input.active,
        display_order: input.displayOrder === undefined ? 999 : input.displayOrder,
      })
      .select(COLUMNS)
      .single();

    if (error) throw databaseError(error);
    return sendJson(res, 201, mapCategory(data));
  }

  if (method === 'PATCH') {
    const id = safeString(first(query.id) || body.id, 60);
    if (!UUID_RE.test(id)) throw new HttpError(400, 'A valid category id is required.');

    // The dashboard sends the full category on edit and on activate/deactivate,
    // so a slug may arrive. It is accepted only when it matches the stored value.
    if (body.slug !== undefined) {
      const current = await supabase
        .from('categories')
        .select('slug')
        .eq('id', id)
        .maybeSingle();

      if (current.error) throw databaseError(current.error);
      if (!current.data) throw new HttpError(404, 'Category not found.');
      if (safeString(body.slug, 40).toLowerCase() !== current.data.slug) {
        throw new HttpError(400, 'A category slug cannot be changed after creation.');
      }
    }

    const input = validateCategory(body, true);
    const patch = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.active !== undefined) patch.active = input.active;
    if (input.displayOrder !== undefined) patch.display_order = input.displayOrder;
    if (Object.keys(patch).length === 0) {
      throw new HttpError(400, 'No category fields were supplied.');
    }

    const { data, error } = await supabase
      .from('categories')
      .update(patch)
      .eq('id', id)
      .select(COLUMNS)
      .maybeSingle();

    if (error) throw databaseError(error);
    if (!data) throw new HttpError(404, 'Category not found.');
    return sendJson(res, 200, mapCategory(data));
  }

  const id = safeString(first(query.id) || body.id, 60);
  if (!UUID_RE.test(id)) throw new HttpError(400, 'A valid category id is required.');

  const { data, error } = await supabase
    .from('categories')
    .delete()
    .eq('id', id)
    .select('id')
    .maybeSingle();

  if (error) throw databaseError(error);
  if (!data) throw new HttpError(404, 'Category not found.');
  return sendJson(res, 200, { id: data.id });
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET', 'POST', 'PATCH', 'DELETE']);