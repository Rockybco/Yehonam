
/**
 * /api/admin/products
 *
 * GET    - Read Stripe catalogue and Supabase metadata.
 * POST   - Create a Stripe product, price and admin metadata.
 * PATCH  - Update a Stripe product, price and admin metadata.
 * DELETE - Archive a Stripe product. Never permanently delete.
 *
 * Stripe reads and writes use separate server-only credentials.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  getAdminClient,
  getStripeAdminWrite,
  getStripeRead,
  listAll,
  mapAdminProduct,
  safeString,
  safeUrl,
  sendJson,
  strictInteger,
} = require('../../admin-api');

const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function priceProductId(price) {
  if (!price) return '';
  if (typeof price.product === 'string') return price.product;
  return (price.product && price.product.id) || '';
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

function validateProduct(body) {
  const name = safeString(body.name, 200);
  const description = safeString(body.description, 4000);
  const categoryId = typeof body.categoryId === 'string'
    ? body.categoryId.trim()
    : '';

  const price = strictInteger(body.price);
  const stock = strictInteger(body.stock);
  const lowStockThreshold = strictInteger(body.lowStockThreshold);
  let displayOrder = null;

  if (name.length < 3) {
    throw new HttpError(400, 'Product name must contain at least 3 characters.');
  }

  if (description.length > 4000) {
    throw new HttpError(400, 'Product description is too long.');
  }

  if (!UUID_RE.test(categoryId)) {
    throw new HttpError(400, 'A valid product category is required.');
  }

  if (price === null || price <= 0) {
    throw new HttpError(400, 'Product price must be a positive amount in cents.');
  }

  if (stock === null || stock < 0) {
    throw new HttpError(400, 'Stock must be a non-negative whole number.');
  }

  if (lowStockThreshold === null || lowStockThreshold < 0) {
    throw new HttpError(400, 'Low-stock threshold must be a non-negative whole number.');
  }

  if (body.displayOrder !== undefined && body.displayOrder !== null && body.displayOrder !== '') {
    displayOrder = strictInteger(body.displayOrder);

    if (displayOrder === null || displayOrder < 0) {
      throw new HttpError(400, 'Display order must be a non-negative whole number.');
    }
  }

  if (!['Active', 'Hidden'].includes(body.status)) {
    throw new HttpError(400, 'Product status must be Active or Hidden.');
  }

  if (typeof body.featured !== 'boolean') {
    throw new HttpError(400, 'Featured must be true or false.');
  }

  let imageUrl = null;

  if (body.imageUrl !== null && body.imageUrl !== undefined && body.imageUrl !== '') {
    imageUrl = safeUrl(body.imageUrl);

    if (!imageUrl) {
      throw new HttpError(400, 'Product image must be a valid HTTP or HTTPS URL.');
    }
  }

  return {
    name,
    description,
    categoryId,
    price,
    stock,
    lowStockThreshold,
    displayOrder,
    hidden: body.status === 'Hidden',
    featured: body.featured,
    imageUrl,
  };
}

async function getCategory(supabase, categoryId) {
  const result = await supabase
    .from('categories')
    .select('id, name, slug, active')
    .eq('id', categoryId)
    .maybeSingle();

  if (result.error) throw databaseError(result.error);

  if (!result.data || result.data.active !== true) {
    throw new HttpError(400, 'The selected category does not exist or is inactive.');
  }

  return result.data;
}

async function getMetadata(supabase, productId) {
  const result = await supabase
    .from('product_metadata')
    .select('stripe_product_id, product_name, category_id, stock, low_stock_threshold, featured, hidden, image_url, display_order, updated_at')
    .eq('stripe_product_id', productId)
    .maybeSingle();

  if (result.error) throw databaseError(result.error);

  return result.data || null;
}

function stripeMetadata(input, category, displayOrder) {
  return {
    category: category.slug,
    featured: String(input.featured),
    hidden: String(input.hidden),
    display_order: String(displayOrder),
  };
}

function defaultPriceMatchesInput(price, input) {
  return Boolean(
    price &&
    price.active === true &&
    price.type === 'one_time' &&
    !price.recurring &&
    String(price.currency || '').toLowerCase() === 'usd' &&
    Number(price.unit_amount) === input.price,
  );
}

async function resolveDefaultPrice(stripe, product) {
  const value = product && product.default_price;

  if (!value) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;

  try {
    return await stripe.prices.retrieve(value);
  } catch (error) {
    if (error && (error.code === 'resource_missing' || error.statusCode === 404)) {
      return null;
    }
    throw error;
  }
}

async function archivePriceBestEffort(stripe, priceId) {
  if (!priceId) return;

  try {
    await stripe.prices.update(priceId, { active: false });
  } catch {
    // Preserve the original failure.
  }
}

async function getMappedProduct(stripe, supabase, product) {
  const [metadata, prices] = await Promise.all([
    getMetadata(supabase, product.id),
    listAll(stripe.prices, {
      product: product.id,
      active: true,
      type: 'one_time',
      currency: 'usd',
    }),
  ]);

  const pricesByProduct = new Map();

  pricesByProduct.set(
    product.id,
    prices.filter((price) =>
      price.active === true &&
      price.type === 'one_time' &&
      String(price.currency).toLowerCase() === 'usd'
    ),
  );

  return mapAdminProduct(product, metadata, pricesByProduct);
}

async function listProducts() {
  const stripe = getStripeRead();
  const supabase = getAdminClient();

  const [stripeProducts, stripePrices, metadataResult] = await Promise.all([
    listAll(stripe.products, {}),
    listAll(stripe.prices, {
      active: true,
      type: 'one_time',
      currency: 'usd',
    }),
    supabase
      .from('product_metadata')
      .select('stripe_product_id, product_name, category_id, stock, low_stock_threshold, featured, hidden, image_url, display_order, updated_at'),
  ]);

  if (metadataResult.error) throw databaseError(metadataResult.error);

  const metadataByProduct = new Map(
    (metadataResult.data || []).map((row) => [row.stripe_product_id, row]),
  );
    console.log('[products-debug] stripe ids:', stripeProducts.map((p) => `${p.id}:${p.active}`).join(', '), '| metadata ids:', [...metadataByProduct.keys()].join(', '));

  const pricesByProduct = new Map();

  for (const price of stripePrices) {
    const productId = priceProductId(price);

    if (!PRODUCT_ID_RE.test(productId)) continue;
    if (price.active !== true || price.type !== 'one_time') continue;
    if (String(price.currency || '').toLowerCase() !== 'usd') continue;

    const list = pricesByProduct.get(productId) || [];
    list.push(price);
    pricesByProduct.set(productId, list);
  }

    // Only list products that have a database record. Archived Stripe products
  // with no record (for example, deleted test items) are hidden from the admin.
  const products = stripeProducts
    .filter((product) => metadataByProduct.has(product.id))
    .map((product) =>
      mapAdminProduct(
        product,
        metadataByProduct.get(product.id),
        pricesByProduct,
      ),
    );

  products.sort((a, b) =>
    (a.displayOrder - b.displayOrder) || a.name.localeCompare(b.name),
  );

  return products;
}

async function createProduct(body, admin) {
  const input = validateProduct(body);
  const stripeRead = getStripeRead();
  const stripe = getStripeAdminWrite();
  const supabase = getAdminClient();

  const category = await getCategory(supabase, input.categoryId);
  const displayOrder = input.displayOrder === null ? 999 : input.displayOrder;

  let stripeProduct = null;
  let stripePrice = null;
  let metadataCreated = false;

  try {
    stripeProduct = await stripe.products.create({
      name: input.name,
      ...(input.description ? { description: input.description } : {}),
      images: input.imageUrl ? [input.imageUrl] : [],
      metadata: stripeMetadata(input, category, displayOrder),
    });

    stripePrice = await stripe.prices.create({
      product: stripeProduct.id,
      unit_amount: input.price,
      currency: 'usd',
      active: true,
    });

    stripeProduct = await stripe.products.update(stripeProduct.id, {
      default_price: stripePrice.id,
    });

    const metadataResult = await supabase.rpc('create_product_metadata', {
      p_stripe_product_id: stripeProduct.id,
      p_product_name: input.name,
      p_category_id: input.categoryId,
      p_stock: input.stock,
      p_low_stock_threshold: input.lowStockThreshold,
      p_featured: input.featured,
      p_hidden: input.hidden,
      p_image_url: input.imageUrl,
      p_display_order: displayOrder,
      p_admin_user_id: admin.userId,
    });

    if (metadataResult.error) throw databaseError(metadataResult.error);

    metadataCreated = true;

    const product = await getMappedProduct(stripeRead, supabase, stripeProduct);

    return sendJsonResult(product);
  } catch (error) {
    // Compensate only before the database accepted the product. Once metadata
    // exists, the Stripe product is live and must not be archived by a read or
    // response-mapping failure.
    if (!metadataCreated) {
      await archivePriceBestEffort(stripe, stripePrice && stripePrice.id);

      if (stripeProduct) {
        try {
          await stripe.products.update(stripeProduct.id, { active: false });
        } catch {
          // Preserve the original error.
        }
      }
    }

    throw error;
  }
}

async function updateProduct(body, admin) {
  const productId = typeof body.id === 'string' ? body.id.trim() : '';

  if (!PRODUCT_ID_RE.test(productId)) {
    throw new HttpError(400, 'A valid Stripe product ID is required.');
  }

  const input = validateProduct(body);
  const stripeRead = getStripeRead();
  const stripe = getStripeAdminWrite();
  const supabase = getAdminClient();

  const [category, metadata, currentProduct] = await Promise.all([
    getCategory(supabase, input.categoryId),
    getMetadata(supabase, productId),
    stripeRead.products.retrieve(productId, { expand: ['default_price'] }),
  ]);

  if (!metadata) {
    throw new HttpError(404, 'Product metadata was not found.');
  }

  if (currentProduct.active === false) {
    throw new HttpError(409, 'Archived products cannot be edited.');
  }

  const displayOrder = input.displayOrder === null
    ? (Number.isInteger(metadata.display_order) ? metadata.display_order : 999)
    : input.displayOrder;

  const oldDefaultPrice = await resolveDefaultPrice(stripeRead, currentProduct);
  let newPrice = null;

  if (!defaultPriceMatchesInput(oldDefaultPrice, input)) {
    newPrice = await stripe.prices.create({
      product: productId,
      unit_amount: input.price,
      currency: 'usd',
      active: true,
    });
  }

  try {
    await stripe.products.update(productId, {
      name: input.name,
      // An empty string clears the description in Stripe.
      description: input.description,
      images: input.imageUrl ? [input.imageUrl] : [],
      metadata: stripeMetadata(input, category, displayOrder),
      ...(newPrice ? { default_price: newPrice.id } : {}),
    });
  } catch (error) {
    // The old default price is untouched. Remove the orphan replacement.
    await archivePriceBestEffort(stripe, newPrice && newPrice.id);
    throw error;
  }

  const metadataUpdate = await supabase
    .from('product_metadata')
    .update({
      product_name: input.name,
      category_id: input.categoryId,
      low_stock_threshold: input.lowStockThreshold,
      featured: input.featured,
      hidden: input.hidden,
      image_url: input.imageUrl,
      display_order: displayOrder,
    })
    .eq('stripe_product_id', productId);

  if (metadataUpdate.error) throw databaseError(metadataUpdate.error);

  const stockDifference = input.stock - Number(metadata.stock || 0);

  if (stockDifference !== 0) {
    const inventoryResult = await supabase.rpc('adjust_inventory', {
      p_stripe_product_id: productId,
      p_change: stockDifference,
      p_reason: 'Stock updated from product editor',
      p_movement_type: 'correction',
      p_admin_user_id: admin.userId,
    });

    if (inventoryResult.error) throw databaseError(inventoryResult.error);
  }

  // Stripe prices are immutable. The replacement is now the default, so the
  // previous default can safely be retired.
  if (
    newPrice &&
    oldDefaultPrice &&
    oldDefaultPrice.active === true &&
    oldDefaultPrice.id !== newPrice.id
  ) {
    await stripe.prices.update(oldDefaultPrice.id, { active: false });
  }

  const updatedProduct = await stripeRead.products.retrieve(productId, {
    expand: ['default_price'],
  });
  const product = await getMappedProduct(stripeRead, supabase, updatedProduct);

  return sendJsonResult(product);
}

async function archiveProduct(body) {
  const productId = typeof body.id === 'string' ? body.id.trim() : '';

  if (!PRODUCT_ID_RE.test(productId)) {
    throw new HttpError(400, 'A valid Stripe product ID is required.');
  }

  const stripeRead = getStripeRead();
  const stripe = getStripeAdminWrite();
  const supabase = getAdminClient();

  let product = await stripeRead.products.retrieve(productId, {
    expand: ['default_price'],
  });

  if (!product || product.deleted === true) {
    throw new HttpError(404, 'Product not found.');
  }

  if (product.active !== false) {
    await stripe.products.update(productId, { active: false });
    product = await stripeRead.products.retrieve(productId, {
      expand: ['default_price'],
    });
  }

  const mapped = await getMappedProduct(stripeRead, supabase, product);

  return sendJsonResult(mapped);
}

function sendJsonResult(body) {
  return { status: 200, body };
}

async function handle(req, res, { admin, body, method }) {
  if (method === 'GET') {
    const products = await listProducts();
    return sendJson(res, 200, products);
  }

  if (method === 'POST') {
    const result = await createProduct(body, admin);
    return sendJson(res, result.status, result.body);
  }

  if (method === 'PATCH') {
    const result = await updateProduct(body, admin);
    return sendJson(res, result.status, result.body);
  }

  if (method === 'DELETE') {
    const result = await archiveProduct(body);
    return sendJson(res, result.status, result.body);
  }
}

module.exports = (req, res) =>
  adminHandler(req, res, handle, ['GET', 'POST', 'PATCH', 'DELETE']);
