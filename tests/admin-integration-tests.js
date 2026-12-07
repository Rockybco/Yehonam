const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

// Clearly non-production addresses and credentials used only by this harness.
const OWNER_EMAIL = 'owner.placeholder@example.test';
const UNAUTHORISED_EMAIL = 'not-approved@example.test';
const CATEGORY_ID = '11111111-1111-4111-8111-111111111111';
const READ_KEY = 'sk_test_read_only_key';
const WRITE_KEY = 'sk_test_admin_write_key';

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

const stripeState = {
  products: new Map(),
  prices: new Map(),
  calls: [],
  failures: {},
  nextProduct: 1,
  nextPrice: 1,
};

function recordStripeCall(client, method, args) {
  stripeState.calls.push({ client, method, args: clone(args) });
  const key = `${client}.${method}`;
  if (stripeState.failures[key]) {
    const failure = stripeState.failures[key];
    delete stripeState.failures[key];
    throw failure;
  }
}

function paginated(values) {
  return { data: values.map(clone), has_more: false };
}

function makeStripeClient(kind) {
  const canWrite = kind === 'write';
  const call = (method, args) => recordStripeCall(kind, method, args);

  return {
    products: {
      list: async (params = {}) => {
        call('products.list', params);
        let products = Array.from(stripeState.products.values());
        if (params.active === true) products = products.filter((product) => product.active === true);
        if (params.active === false) products = products.filter((product) => product.active === false);
        return paginated(products);
      },
      retrieve: async (id, params = {}) => {
        call('products.retrieve', { id, params });
        const product = stripeState.products.get(id);
        if (!product) {
          const error = new Error(`No such product: ${id}`);
          error.code = 'resource_missing';
          error.statusCode = 404;
          throw error;
        }
        const result = clone(product);
        if (Array.isArray(params.expand) && params.expand.includes('default_price') && typeof result.default_price === 'string') {
          result.default_price = clone(stripeState.prices.get(result.default_price)) || null;
        }
        return result;
      },
      create: async (params = {}) => {
        call('products.create', params);
        if (!canWrite) throw new Error('The read-only Stripe credential cannot create products.');
        const id = `prod_TEST${stripeState.nextProduct++}`;
        const product = {
          id,
          name: params.name,
          description: params.description || '',
          images: Array.isArray(params.images) ? clone(params.images) : [],
          active: true,
          created: 1000 + stripeState.nextProduct,
          metadata: clone(params.metadata) || {},
          default_price: null,
        };
        stripeState.products.set(id, product);
        return clone(product);
      },
      update: async (id, params = {}) => {
        call('products.update', { id, params });
        if (!canWrite) throw new Error('The read-only Stripe credential cannot update products.');
        const product = stripeState.products.get(id);
        if (!product) throw new Error(`No such product: ${id}`);
        if (typeof params.name === 'string') product.name = params.name;
        if (typeof params.description === 'string') product.description = params.description;
        if (Array.isArray(params.images)) product.images = clone(params.images);
        if (params.metadata && typeof params.metadata === 'object') {
          product.metadata = { ...(product.metadata || {}), ...clone(params.metadata) };
        }
        if (typeof params.default_price === 'string') product.default_price = params.default_price;
        if (typeof params.active === 'boolean') product.active = params.active;
        return clone(product);
      },
      del: async () => {
        throw new Error('Product deletion is forbidden by the admin product handler.');
      },
    },
    prices: {
      list: async (params = {}) => {
        call('prices.list', params);
        let prices = Array.from(stripeState.prices.values());
        if (params.product) prices = prices.filter((price) => price.product === params.product);
        if (params.active === true) prices = prices.filter((price) => price.active === true);
        if (params.active === false) prices = prices.filter((price) => price.active === false);
        if (params.type) prices = prices.filter((price) => price.type === params.type);
        if (params.currency) prices = prices.filter((price) => price.currency === params.currency);
        return paginated(prices);
      },
      retrieve: async (id) => {
        call('prices.retrieve', { id });
        const price = stripeState.prices.get(id);
        if (!price) {
          const error = new Error(`No such price: ${id}`);
          error.code = 'resource_missing';
          error.statusCode = 404;
          throw error;
        }
        return clone(price);
      },
      create: async (params = {}) => {
        call('prices.create', params);
        if (!canWrite) throw new Error('The read-only Stripe credential cannot create prices.');
        const id = `price_TEST${stripeState.nextPrice++}`;
        const price = {
          id,
          product: params.product,
          active: params.active !== false,
          type: params.recurring ? 'recurring' : 'one_time',
          currency: params.currency,
          unit_amount: params.unit_amount,
          nickname: params.nickname || '',
          metadata: clone(params.metadata) || {},
          recurring: params.recurring || null,
        };
        stripeState.prices.set(id, price);
        return clone(price);
      },
      update: async (id, params = {}) => {
        call('prices.update', { id, params });
        if (!canWrite) throw new Error('The read-only Stripe credential cannot update prices.');
        const price = stripeState.prices.get(id);
        if (!price) throw new Error(`No such price: ${id}`);
        if (typeof params.active === 'boolean') price.active = params.active;
        if (typeof params.nickname === 'string') price.nickname = params.nickname;
        if (params.metadata && typeof params.metadata === 'object') {
          price.metadata = { ...(price.metadata || {}), ...clone(params.metadata) };
        }
        return clone(price);
      },
    },
  };
}

const stripeRead = makeStripeClient('read');
const stripeWrite = makeStripeClient('write');
const stripeFactoryCalls = [];

function seedStripeProduct({ id, name, description = '', images = [], active = true, created = 100, metadata = {}, defaultPrice = null }) {
  stripeState.products.set(id, {
    id,
    name,
    description,
    images,
    active,
    created,
    metadata,
    default_price: defaultPrice,
  });
}

function seedStripePrice({ id, product, amount, active = true, nickname = '', metadata = {} }) {
  stripeState.prices.set(id, {
    id,
    product,
    active,
    type: 'one_time',
    currency: 'usd',
    unit_amount: amount,
    nickname,
    metadata,
    recurring: null,
  });
}

seedStripeProduct({
  id: 'prod_A1',
  name: 'Alpha Oil',
  description: 'Alpha',
  images: ['https://cdn.example.test/alpha.jpg'],
  created: 100,
  metadata: { category: 'haircare', featured: 'true', hidden: 'false', display_order: '1' },
  defaultPrice: 'price_A1',
});
seedStripeProduct({
  id: 'prod_B1',
  name: 'Beta Bar',
  description: 'Beta',
  created: 200,
  metadata: {},
});
seedStripeProduct({
  id: 'prod_C1',
  name: 'Archived Oil',
  description: 'Old',
  active: false,
  created: 50,
  metadata: {},
});
seedStripePrice({ id: 'price_A1', product: 'prod_A1', amount: 2500, nickname: '100 ml' });

const adminProfile = {
  user_id: 'user-admin',
  username: 'administrator',
  active: true,
  role: 'owner',
};

const unauthorisedProfile = {
  ...adminProfile,
  user_id: 'user-unauthorised',
  username: 'not-approved',
  active: false,
};

const supabaseState = {
  calls: [],
  rpcCalls: [],
  rpcErrors: {},
  tableErrors: {},
  invites: [],
  signedUploads: [],
  inventoryMovements: [],
  productMetadata: new Map([
    ['prod_A1', {
      stripe_product_id: 'prod_A1',
      product_name: 'Alpha Oil',
      category_id: CATEGORY_ID,
      stock: 7,
      low_stock_threshold: 3,
      featured: true,
      hidden: false,
      image_url: null,
      display_order: 1,
      updated_at: '2026-01-01T00:00:00.000Z',
    }],
    ['prod_B1', {
      stripe_product_id: 'prod_B1',
      product_name: 'Beta Bar',
      category_id: CATEGORY_ID,
      stock: 2,
      low_stock_threshold: 5,
      featured: false,
      hidden: true,
      image_url: null,
      display_order: 2,
      updated_at: '2026-01-01T00:00:00.000Z',
    }],
    ['prod_C1', {
      stripe_product_id: 'prod_C1',
      product_name: 'Archived Oil',
      category_id: CATEGORY_ID,
      stock: 0,
      low_stock_threshold: 5,
      featured: false,
      hidden: false,
      image_url: null,
      display_order: 3,
      updated_at: '2026-01-01T00:00:00.000Z',
    }],
  ]),
  responders: {
    admin_profiles: {
      select: async ({ filters, mode }) => {
        const row = filters.user_id === 'user-admin'
          ? adminProfile
          : filters.user_id === 'user-unauthorised' ? unauthorisedProfile : null;
        return { data: mode === 'then' ? (row ? [row] : []) : row, error: null };
      },
      update: async () => ({ data: adminProfile, error: null }),
      upsert: async () => ({ data: adminProfile, error: null }),
    },
    product_metadata: {
      select: async ({ filters, mode }) => {
        let rows = Array.from(supabaseState.productMetadata.values());
        if (filters.stripe_product_id) {
          rows = rows.filter((row) => row.stripe_product_id === filters.stripe_product_id);
        }
        return { data: mode === 'then' ? rows.map(clone) : clone(rows[0] || null), error: null };
      },
      update: async ({ payload, filters, mode }) => {
        if (supabaseState.tableErrors['product_metadata.update']) {
          const error = supabaseState.tableErrors['product_metadata.update'];
          delete supabaseState.tableErrors['product_metadata.update'];
          return { data: null, error };
        }
        let rows = Array.from(supabaseState.productMetadata.values());
        if (filters.stripe_product_id) {
          rows = rows.filter((row) => row.stripe_product_id === filters.stripe_product_id);
        }
        for (const row of rows) {
          Object.assign(row, clone(payload), { updated_at: '2026-01-04T00:00:00.000Z' });
        }
        return { data: mode === 'then' ? rows.map(clone) : clone(rows[0] || null), error: null };
      },
    },
    categories: {
      select: async () => ({
        data: [{ id: CATEGORY_ID, name: 'Haircare', slug: 'haircare', description: '', active: true, display_order: 1 }],
        error: null,
      }),
      insert: async ({ payload }) => ({
        data: {
          id: '22222222-2222-4222-8222-222222222222',
          name: payload.name,
          slug: payload.slug,
          description: payload.description || '',
          active: payload.active !== false,
          display_order: payload.display_order,
        },
        error: null,
      }),
    },
    orders: {
      select: async () => ({
        data: [{
          id: 'cs_test_admin123',
          customer_name: 'Ada Lovelace',
          customer_email: 'ada@example.test',
          customer_address: '1 Example Street',
          placed_at: '2026-01-02T00:00:00.000Z',
          payment_status: 'Paid',
          fulfilment_status: 'Processing',
          payment_intent_id: 'pi_test_admin123',
          currency: 'usd',
          amount_total: 2000,
          amount_discount: 500,
        }],
        error: null,
      }),
      update: async () => ({ data: { id: 'cs_test_admin123' }, error: null }),
    },
    order_lines: {
      select: async () => ({
        data: [{ order_id: 'cs_test_admin123', product_id: 'prod_A1', name: 'Alpha Oil', quantity: 1, unit_price: 2500, inventory_shortfall: 1 }],
        error: null,
      }),
    },
    store_settings: {
      select: async () => ({
        data: { id: 1, store_name: 'Yehonam Suds, Hair & Body', support_email: '', default_low_stock_threshold: 5 },
        error: null,
      }),
      upsert: async () => ({
        data: { id: 1, store_name: 'Yehonam Suds, Hair & Body', support_email: '', default_low_stock_threshold: 5 },
        error: null,
      }),
    },
  },
};

function makeQuery(table, operation = 'select', payload = null, filters = {}) {
  const response = async (mode) => {
    supabaseState.calls.push({ table, operation, payload, filters, mode });
    const responder = (supabaseState.responders[table] && supabaseState.responders[table][operation]) ||
      (async () => ({ data: mode === 'then' ? [] : null, error: null }));
    const result = await responder({ payload, filters, mode, table });
    if (mode === 'maybeSingle' && Array.isArray(result.data)) {
      return { ...result, data: result.data[0] || null };
    }
    if (mode === 'single' && Array.isArray(result.data)) {
      return { ...result, data: result.data[0] || null };
    }
    return result;
  };

  const query = {
    select() { return query; },
    insert(value) { return makeQuery(table, 'insert', value, filters); },
    update(value) { return makeQuery(table, 'update', value, filters); },
    delete() { return makeQuery(table, 'delete', null, filters); },
    upsert(value, options) { return makeQuery(table, 'upsert', { value, options }, filters); },
    eq(column, value) { return makeQuery(table, operation, payload, { ...filters, [column]: value }); },
    in(column, values) { return makeQuery(table, operation, payload, { ...filters, [column]: values }); },
    order() { return query; },
    limit() { return query; },
    maybeSingle: () => response('maybeSingle'),
    single: () => response('single'),
    then(resolve, reject) { return response('then').then(resolve, reject); },
  };
  return query;
}

const supabaseMock = {
  auth: {
    getUser: async (token) => {
      if (token === 'admin-token') {
        return { data: { user: { id: 'user-admin', email: OWNER_EMAIL.toUpperCase() } }, error: null };
      }
      if (token === 'outsider-token') {
        return { data: { user: { id: 'user-outsider', email: 'outsider@example.test' } }, error: null };
      }
      if (token === 'unauthorised-email-token') {
        return { data: { user: { id: 'user-unauthorised', email: UNAUTHORISED_EMAIL } }, error: null };
      }
      return { data: null, error: new Error('Invalid token') };
    },
    admin: {
      inviteUserByEmail: async (email, options) => {
        supabaseState.invites.push({ email, options });
        return { data: { user: { id: 'user-invited' } }, error: null };
      },
      deleteUser: async () => ({ error: null }),
    },
  },
  from: (table) => makeQuery(table),
  rpc: async (name, params) => {
    supabaseState.rpcCalls.push({ name, params: clone(params) });

    if (supabaseState.rpcErrors[name]) {
      const error = supabaseState.rpcErrors[name];
      delete supabaseState.rpcErrors[name];
      return { data: null, error };
    }

    if (name === 'create_product_metadata') {
      if (supabaseState.productMetadata.has(params.p_stripe_product_id)) {
        return { data: null, error: { code: '23505', message: 'Product metadata already exists' } };
      }

      supabaseState.productMetadata.set(params.p_stripe_product_id, {
        stripe_product_id: params.p_stripe_product_id,
        product_name: params.p_product_name,
        category_id: params.p_category_id,
        stock: params.p_stock,
        low_stock_threshold: params.p_low_stock_threshold,
        featured: params.p_featured,
        hidden: params.p_hidden,
        image_url: params.p_image_url,
        display_order: params.p_display_order,
        updated_at: '2026-01-04T00:00:00.000Z',
      });

      if (params.p_stock > 0) {
        supabaseState.inventoryMovements.push({
          stripe_product_id: params.p_stripe_product_id,
          previous_quantity: 0,
          new_quantity: params.p_stock,
          quantity_change: params.p_stock,
          reason: 'Initial stock on product creation',
          movement_type: 'correction',
          admin_user_id: params.p_admin_user_id,
        });
      }

      return {
        data: [{ stripe_product_id: params.p_stripe_product_id, stock: params.p_stock }],
        error: null,
      };
    }

    if (name === 'adjust_inventory') {
      const row = supabaseState.productMetadata.get(params.p_stripe_product_id);
      if (!row) return { data: null, error: { code: 'P0002', message: 'Product metadata not found' } };

      const previous = row.stock;
      const next = previous + params.p_change;
      if (next < 0) {
        return { data: null, error: { code: '23514', message: 'Stock cannot be negative' } };
      }

      row.stock = next;
      row.updated_at = '2026-01-04T00:00:00.000Z';
      supabaseState.inventoryMovements.push({
        stripe_product_id: params.p_stripe_product_id,
        previous_quantity: previous,
        new_quantity: next,
        quantity_change: params.p_change,
        reason: params.p_reason,
        movement_type: params.p_movement_type,
        admin_user_id: params.p_admin_user_id,
      });

      return { data: [{ quantity_on_hand: next }], error: null };
    }

    return { data: [{ quantity_on_hand: 5 }], error: null };
  },
  storage: {
    from: (bucket) => ({
      createSignedUploadUrl: async (uploadPath) => {
        supabaseState.signedUploads.push({ bucket, path: uploadPath });
        return { data: { token: 'upload-token', signedUrl: 'https://storage.example.test/upload' }, error: null };
      },
      getPublicUrl: (uploadPath) => ({ data: { publicUrl: `https://storage.example.test/${bucket}/${uploadPath}` } }),
    }),
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'stripe') {
    return (key) => {
      stripeFactoryCalls.push(key);
      if (key === READ_KEY) return stripeRead;
      if (key === WRITE_KEY) return stripeWrite;
      throw new Error(`Unexpected Stripe credential in test: ${key}`);
    };
  }
  if (request === '@supabase/supabase-js') return { createClient: () => supabaseMock };
  return originalLoad.call(this, request, parent, isMain);
};

process.env.SUPABASE_URL = 'https://project.supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-mock';
process.env.SITE_URL = 'https://shop.example.test';
process.env.STRIPE_SECRET_KEY = READ_KEY;
process.env.STRIPE_ADMIN_SECRET_KEY = WRITE_KEY;

const adminApi = require(path.join(ROOT, 'lib/admin-api.js'));

const handlers = {
  session: require(path.join(ROOT, 'lib/admin/handlers/session.js')),
  products: require(path.join(ROOT, 'lib/admin/handlers/products.js')),
  categories: require(path.join(ROOT, 'lib/admin/handlers/categories.js')),
  orders: require(path.join(ROOT, 'lib/admin/handlers/orders.js')),
  inventory: require(path.join(ROOT, 'lib/admin/handlers/inventory.js')),
  movements: require(path.join(ROOT, 'lib/admin/handlers/inventory-movements.js')),
  settings: require(path.join(ROOT, 'lib/admin/handlers/settings.js')),
  profile: require(path.join(ROOT, 'lib/admin/handlers/profile.js')),
  productImage: require(path.join(ROOT, 'lib/admin/handlers/product-image.js')),
};

const publicHandlers = {
  products: require(path.join(ROOT, 'api/get-products.js')),
  product: require(path.join(ROOT, 'api/get-product.js')),
};

function validProduct(overrides = {}) {
  return {
    name: 'Cedar Body Wash',
    description: 'A gentle body wash.',
    categoryId: CATEGORY_ID,
    price: 2599,
    stock: 4,
    lowStockThreshold: 2,
    status: 'Active',
    featured: true,
    imageUrl: 'https://cdn.example.test/cedar.jpg',
    displayOrder: 7,
    ...overrides,
  };
}

function seedAdminProduct(id, options = {}) {
  const priceId = options.priceId || `price_${id.replace(/^prod_/, '')}`;
  const amount = options.price ?? 2000;
  const metadata = options.metadata || {
    category: 'haircare',
    featured: String(options.featured === true),
    hidden: String(options.hidden === true),
    display_order: String(options.displayOrder ?? 999),
  };

  seedStripeProduct({
    id,
    name: options.name || `Product ${id}`,
    description: options.description || '',
    images: options.imageUrl ? [options.imageUrl] : [],
    active: options.active !== false,
    created: options.created || 500,
    metadata,
    defaultPrice: options.defaultPrice === undefined ? priceId : options.defaultPrice,
  });

  if (options.defaultPrice !== null) {
    seedStripePrice({
      id: priceId,
      product: id,
      amount,
      active: options.priceActive !== false,
    });
  }

  supabaseState.productMetadata.set(id, {
    stripe_product_id: id,
    product_name: options.name || `Product ${id}`,
    category_id: CATEGORY_ID,
    stock: options.stock ?? 5,
    low_stock_threshold: options.lowStockThreshold ?? 2,
    featured: options.featured === true,
    hidden: options.hidden === true,
    image_url: options.imageUrl || null,
    display_order: options.displayOrder ?? 999,
    updated_at: '2026-01-01T00:00:00.000Z',
  });

  return { priceId, amount };
}

const adminApiRequests = [
  ['session', handlers.session, 'GET', undefined],
  ['products', handlers.products, 'GET', undefined],
  ['product create', handlers.products, 'POST', validProduct()],
  ['product update', handlers.products, 'PATCH', { ...validProduct(), id: 'prod_A1' }],
  ['product archive', handlers.products, 'DELETE', { id: 'prod_A1' }],
  ['categories', handlers.categories, 'GET', undefined],
  ['orders', handlers.orders, 'GET', undefined],
  ['inventory', handlers.inventory, 'POST', { productId: 'prod_A1', change: 1, reason: 'Auth test' }],
  ['inventory movements', handlers.movements, 'GET', undefined],
  ['settings', handlers.settings, 'PATCH', { defaultLowStockThreshold: 8 }],
  ['profile', handlers.profile, 'PATCH', { username: 'administrator' }],
  ['product image', handlers.productImage, 'POST', {
    productId: 'prod_A1',
    fileName: 'My Product.png',
    contentType: 'image/png',
    contentLength: 1024,
  }],
];

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    setHeader(key, value) { this.headers[String(key).toLowerCase()] = value; },
    end() { return this; },
  };
}

function req(method, body, options = {}) {
  return {
    method,
    body,
    query: options.query || {},
    headers: {
      authorization: options.token === null ? undefined : `Bearer ${options.token || 'admin-token'}`,
      origin: options.origin,
    },
  };
}

async function call(handler, request) {
  const res = makeRes();
  await handler(request, res);
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

function clearStripeCalls() {
  stripeState.calls.length = 0;
}

function stripeCalls(client) {
  return stripeState.calls.filter((entry) => entry.client === client);
}

function stripeWrites() {
  return stripeCalls('write');
}

function findStripeWrite(method) {
  return stripeWrites().find((entry) => entry.method === method);
}

function readAdminSources() {
  const sources = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) sources.push(fs.readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(ROOT, 'admin/src'));
  return sources.join('\n');
}

async function main() {
  const results = [];
  const test = async (name, fn) => {
    try {
      await fn();
      results.push(`PASS ${name}`);
    } catch (error) {
      results.push(`FAIL ${name}: ${error.message}`);
      process.exitCode = 1;
    }
  };

  await test('the fixed administrator allowlist is removed', () => {
    const sources = [
      read('lib/admin-api.js'),
      read('.env.example'),
    ].join('\n');
    assert.ok(!/ADMIN_ALLOWED_EMAILS/.test(sources), 'no allowlist configuration remains');
    assert.ok(/database-backed/i.test(read('docs/admin-api.md')));
    assert.strictEqual(typeof adminApi.getAllowedAdminEmails, 'undefined');
    assert.strictEqual(typeof adminApi.isAllowedAdminEmail, 'undefined');
    assert.strictEqual(adminApi.normalizeEmail(` ${OWNER_EMAIL.toUpperCase()} `), OWNER_EMAIL);
  });

  await test('every admin API rejects unauthenticated requests', async () => {
    clearStripeCalls();
    for (const [name, handler, method, body] of adminApiRequests) {
      const out = await call(handler, req(method, body, { token: null }));
      assert.strictEqual(out.status, 401, `${name} accepted an unauthenticated request`);
    }
    assert.strictEqual(stripeWrites().length, 0, 'unauthenticated requests never write to Stripe');
  });

  await test('an unauthorised email cannot be provisioned or access admin APIs', async () => {
    clearStripeCalls();
    for (const [name, handler, method, body] of adminApiRequests) {
      const out = await call(handler, req(method, body, { token: 'unauthorised-email-token' }));
      assert.strictEqual(out.status, 403, `${name} accepted an unapproved email address`);
    }
    assert.strictEqual(supabaseState.invites.length, 0, 'no administrator was provisioned');
    assert.strictEqual(stripeWrites().length, 0, 'unauthorised requests never write to Stripe');
  });

  await test('there is no public registration route', () => {
    for (const file of [
      'api/admin/register.js',
      'admin/src/pages/Register.tsx',
    ]) {
      assert.strictEqual(fs.existsSync(path.join(ROOT, file)), false, `${file} must not exist`);
    }

    const clientSources = [
      read('admin/src/App.tsx'),
      read('admin/src/lib/router.ts'),
      read('admin/src/lib/api.ts'),
      read('admin/src/lib/auth.tsx'),
    ].join('\n');
    assert.ok(!/signUp|createUser/i.test(clientSources), 'the browser has no account creation path');

    const adminDir = path.join(ROOT, 'api/admin');
    const adminApiFiles = fs.existsSync(adminDir)
      ? fs.readdirSync(adminDir).filter((name) => name.endsWith('.js')).map((name) => read(path.join('api/admin', name)))
      : [];
    if (fs.existsSync(path.join(ROOT, 'api/admin.js'))) adminApiFiles.push(read('api/admin.js'));
    const serverSources = [
      ...adminApiFiles,
      ...fs.readdirSync(path.join(ROOT, 'lib/admin/handlers')).flatMap((name) => {
        const full = path.join(ROOT, 'lib/admin/handlers', name);
        if (fs.statSync(full).isDirectory()) {
          return fs.readdirSync(full).filter((child) => child.endsWith('.js')).map((child) => read(path.join('lib/admin/handlers', name, child)));
        }
        return name.endsWith('.js') ? [read(path.join('lib/admin/handlers', name))] : [];
      }),
    ].join('\n');
    assert.ok(!/auth\.admin\.createUser|signUp\(/i.test(serverSources), 'the server has no public signup route');

    const membership = read('supabase/migrations/0003_admin_membership.sql');
    assert.ok(membership.includes('admin_profiles_single_active_owner'), 'single owner index exists');
    assert.ok(membership.includes("role in ('owner', 'admin')"), 'role check exists');
    assert.strictEqual(supabaseState.invites.length, 0);
  });

  await test('admin session rejects a missing token', async () => {
    const out = await call(handlers.session, req('GET', undefined, { token: null }));
    assert.strictEqual(out.status, 401);
  });

  await test('admin session rejects a user without an admin profile', async () => {
    const out = await call(handlers.session, req('GET', undefined, { token: 'outsider-token' }));
    assert.strictEqual(out.status, 403);
  });

  await test('admin session rejects a disabled administrator account', async () => {
    const original = supabaseState.responders.admin_profiles.select;
    supabaseState.responders.admin_profiles.select = async ({ mode }) => {
      const row = { ...adminProfile, active: false };
      return { data: mode === 'then' ? [row] : row, error: null };
    };
    try {
      const out = await call(handlers.session, req('GET'));
      assert.strictEqual(out.status, 403);
    } finally {
      supabaseState.responders.admin_profiles.select = original;
    }
  });

  await test('admin mutations reject a disabled administrator account', async () => {
    const original = supabaseState.responders.admin_profiles.select;
    supabaseState.responders.admin_profiles.select = async ({ mode }) => {
      const row = { ...adminProfile, active: false };
      return { data: mode === 'then' ? [row] : row, error: null };
    };
    try {
      const out = await call(handlers.inventory, req('POST', {
        productId: 'prod_A1',
        change: 1,
        reason: 'Disabled account test',
      }));
      assert.strictEqual(out.status, 403);
    } finally {
      supabaseState.responders.admin_profiles.select = original;
    }
  });

  await test('admin session returns the server-verified profile', async () => {
    const out = await call(handlers.session, req('GET'));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.authenticated, true);
    assert.deepStrictEqual(out.body.profile, {
      userId: 'user-admin',
      username: 'administrator',
      email: OWNER_EMAIL,
      role: 'owner',
      isOwner: true,
    });
  });

  await test('admin products merges Stripe data with Supabase metadata', async () => {
    const out = await call(handlers.products, req('GET'));
    assert.strictEqual(out.status, 200);
    const alpha = out.body.find((product) => product.id === 'prod_A1');
    const beta = out.body.find((product) => product.id === 'prod_B1');
    const archived = out.body.find((product) => product.id === 'prod_C1');
    assert.strictEqual(alpha.price, 2500);
    assert.strictEqual(alpha.stock, 7);
    assert.strictEqual(alpha.status, 'Active');
    assert.strictEqual(alpha.displayOrder, 1);
    assert.strictEqual(beta.status, 'Hidden');
    assert.strictEqual(beta.price, 0);
    assert.strictEqual(archived.status, 'Archived');
    assert.strictEqual(stripeCalls('read').length > 0, true, 'admin reads use the Stripe read credential');
  });

  await test('admin product creation creates an active one-time price, metadata and initial stock', async () => {
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    supabaseState.inventoryMovements.length = 0;
    stripeFactoryCalls.length = 0;

    const out = await call(handlers.products, req('POST', validProduct({
      name: 'Cedar Body Wash',
      price: 2599,
      stock: 4,
      displayOrder: 7,
      status: 'Hidden',
      adminUserId: 'forged-browser-admin',
    }), {
      origin: 'https://shop.example.test',
    }));

    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.name, 'Cedar Body Wash');
    assert.strictEqual(out.body.price, 2599);
    assert.strictEqual(out.body.stock, 4);
    assert.strictEqual(out.body.displayOrder, 7);
    assert.strictEqual(out.body.status, 'Hidden');
    assert.strictEqual(out.body.featured, true);

    const productCreate = findStripeWrite('products.create');
    const priceCreate = findStripeWrite('prices.create');
    const productUpdate = findStripeWrite('products.update');
    assert.ok(productCreate, 'Stripe product was created through the write credential');
    assert.ok(priceCreate, 'Stripe price was created through the write credential');
    assert.ok(productUpdate, 'the new price was assigned as the default');
    assert.strictEqual(productCreate.args.metadata.hidden, 'true');
    assert.strictEqual(productCreate.args.metadata.display_order, '7');
    assert.strictEqual(priceCreate.args.active, true);
    assert.strictEqual(priceCreate.args.currency, 'usd');
    assert.strictEqual(priceCreate.args.unit_amount, 2599);
    assert.strictEqual(priceCreate.args.recurring, undefined);
    assert.strictEqual(productUpdate.args.params.default_price, out.body.defaultPriceId);

    const createdProduct = stripeState.products.get(out.body.id);
    const createdPrice = stripeState.prices.get(out.body.defaultPriceId);
    assert.strictEqual(createdProduct.active, true);
    assert.strictEqual(createdProduct.default_price, createdPrice.id);
    assert.strictEqual(createdPrice.active, true);
    assert.strictEqual(createdPrice.type, 'one_time');
    assert.strictEqual(createdPrice.currency, 'usd');

    const rpc = supabaseState.rpcCalls.find((entry) => entry.name === 'create_product_metadata');
    assert.ok(rpc, 'metadata and initial inventory were created atomically');
    assert.strictEqual(rpc.params.p_stock, 4);
    assert.strictEqual(rpc.params.p_low_stock_threshold, 2);
    assert.strictEqual(rpc.params.p_hidden, true);
    assert.strictEqual(rpc.params.p_display_order, 7);
    assert.strictEqual(rpc.params.p_admin_user_id, 'user-admin');
    assert.notStrictEqual(rpc.params.p_admin_user_id, 'forged-browser-admin');

    const movement = supabaseState.inventoryMovements.find((entry) => entry.stripe_product_id === out.body.id);
    assert.ok(movement, 'initial stock movement was recorded');
    assert.strictEqual(movement.previous_quantity, 0);
    assert.strictEqual(movement.new_quantity, 4);
    assert.strictEqual(movement.quantity_change, 4);
    assert.strictEqual(movement.admin_user_id, 'user-admin');

    assert.ok(stripeCalls('read').some((entry) => entry.method === 'prices.list'), 'response mapping used the read credential');
    assert.ok(!stripeCalls('read').some((entry) => entry.method.endsWith('.create')), 'the read credential never wrote to Stripe');
    assert.ok(!stripeWrites().some((entry) => entry.method === 'products.del'), 'products are never permanently deleted');
  });

  await test('admin product editing replaces the default price and records stock through adjust_inventory', async () => {
    const fixture = seedAdminProduct('prod_EDIT1', {
      name: 'Old name',
      description: 'Old description',
      price: 2000,
      stock: 5,
      lowStockThreshold: 2,
      displayOrder: 3,
    });
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    supabaseState.inventoryMovements.length = 0;

    const out = await call(handlers.products, req('PATCH', {
      id: 'prod_EDIT1',
      name: 'Updated name',
      description: 'Updated description',
      categoryId: CATEGORY_ID,
      price: 2600,
      stock: 9,
      lowStockThreshold: 4,
      status: 'Hidden',
      featured: true,
      imageUrl: 'https://cdn.example.test/updated.jpg',
      displayOrder: 5,
      adminUserId: 'forged-browser-admin',
    }, {
      origin: 'https://shop.example.test',
    }));

    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.name, 'Updated name');
    assert.strictEqual(out.body.price, 2600);
    assert.strictEqual(out.body.stock, 9);
    assert.strictEqual(out.body.displayOrder, 5);
    assert.strictEqual(out.body.status, 'Hidden');

    const priceCreate = findStripeWrite('prices.create');
    const productUpdate = findStripeWrite('products.update');
    const oldPriceUpdate = stripeWrites().find((entry) =>
      entry.method === 'prices.update' && entry.args.id === fixture.priceId
    );
    assert.ok(priceCreate, 'a replacement price was created');
    assert.ok(productUpdate, 'the replacement was assigned as default');
    assert.ok(oldPriceUpdate, 'the old price was archived');
    assert.strictEqual(priceCreate.args.active, true);
    assert.strictEqual(priceCreate.args.currency, 'usd');
    assert.strictEqual(priceCreate.args.unit_amount, 2600);
    assert.strictEqual(productUpdate.args.params.default_price, out.body.defaultPriceId);
    assert.strictEqual(productUpdate.args.params.name, 'Updated name', 'the new name is sent to Stripe');
    assert.strictEqual(oldPriceUpdate.args.params.active, false);

    const priceCreateIndex = stripeState.calls.indexOf(priceCreate);
    const productUpdateIndex = stripeState.calls.indexOf(productUpdate);
    const oldPriceUpdateIndex = stripeState.calls.indexOf(oldPriceUpdate);
    assert.ok(priceCreateIndex < productUpdateIndex, 'replacement price is created before the default changes');
    assert.ok(productUpdateIndex < oldPriceUpdateIndex, 'old price is archived only after the default changes');

    assert.strictEqual(stripeState.products.get('prod_EDIT1').default_price, out.body.defaultPriceId);
    assert.strictEqual(stripeState.prices.get(fixture.priceId).active, false);
    assert.strictEqual(stripeState.prices.get(out.body.defaultPriceId).active, true);

    const metadata = supabaseState.productMetadata.get('prod_EDIT1');
    assert.strictEqual(metadata.product_name, 'Updated name');
    assert.strictEqual(metadata.display_order, 5);
    assert.strictEqual(metadata.hidden, true);
    assert.strictEqual(metadata.stock, 9);

    const inventory = supabaseState.rpcCalls.find((entry) => entry.name === 'adjust_inventory');
    assert.ok(inventory, 'stock changed through adjust_inventory');
    assert.strictEqual(inventory.params.p_change, 4);
    assert.strictEqual(inventory.params.p_movement_type, 'correction');
    assert.strictEqual(inventory.params.p_admin_user_id, 'user-admin');
    assert.notStrictEqual(inventory.params.p_admin_user_id, 'forged-browser-admin');
    assert.ok(stripeCalls('read').some((entry) => entry.method === 'products.retrieve'));
  });

  await test('editing without a price change reuses the current default price', async () => {
    seedAdminProduct('prod_SAMEPRICE', { price: 1800, stock: 6 });
    clearStripeCalls();

    const out = await call(handlers.products, req('PATCH', validProduct({
      id: 'prod_SAMEPRICE',
      name: 'Same price product',
      price: 1800,
      stock: 6,
      displayOrder: 8,
    })));

    assert.strictEqual(out.status, 200);
    assert.strictEqual(findStripeWrite('prices.create'), undefined);
    assert.strictEqual(findStripeWrite('prices.update'), undefined);
    assert.strictEqual(out.body.price, 1800);
    assert.strictEqual(out.body.displayOrder, 8);
  });

  await test('a failed default-price update leaves the old price active', async () => {
    const fixture = seedAdminProduct('prod_PRICEFAIL', { price: 2100, stock: 3 });
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    stripeState.failures['write.products.update'] = new Error('Stripe default-price update failed');

    const out = await call(handlers.products, req('PATCH', validProduct({
      id: 'prod_PRICEFAIL',
      name: 'Price failure',
      price: 3300,
      stock: 3,
    })));

    assert.strictEqual(out.status, 500);
    assert.strictEqual(stripeState.products.get('prod_PRICEFAIL').default_price, fixture.priceId);
    assert.strictEqual(stripeState.prices.get(fixture.priceId).active, true, 'old price remains active');

    const replacement = stripeWrites()
      .filter((entry) => entry.method === 'prices.create')
      .map((entry) => entry.args)
      .find((args) => args.unit_amount === 3300);
    assert.ok(replacement, 'replacement price was attempted');
    const replacementId = Array.from(stripeState.prices.values())
      .find((price) => price.product === 'prod_PRICEFAIL' && price.unit_amount === 3300).id;
    assert.strictEqual(stripeState.prices.get(replacementId).active, false, 'orphan replacement was retired');
    assert.strictEqual(supabaseState.rpcCalls.length, 0, 'database inventory was not changed');
  });

  await test('a failed replacement-price creation leaves the old price active', async () => {
    const fixture = seedAdminProduct('prod_PRICECREATEFAIL', { price: 2200, stock: 3 });
    clearStripeCalls();
    stripeState.failures['write.prices.create'] = new Error('Stripe price creation failed');

    const out = await call(handlers.products, req('PATCH', validProduct({
      id: 'prod_PRICECREATEFAIL',
      name: 'Price create failure',
      price: 3400,
      stock: 3,
    })));

    assert.strictEqual(out.status, 500);
    assert.strictEqual(stripeState.products.get('prod_PRICECREATEFAIL').default_price, fixture.priceId);
    assert.strictEqual(stripeState.prices.get(fixture.priceId).active, true);
    assert.strictEqual(findStripeWrite('products.update'), undefined, 'default price was not changed');
  });

  await test('admin product archiving uses active false and repeated requests are safe', async () => {
    seedAdminProduct('prod_ARCHIVE1', { name: 'Archive Me', price: 1500, stock: 2 });
    clearStripeCalls();

    const first = await call(handlers.products, req('DELETE', { id: 'prod_ARCHIVE1' }));
    assert.strictEqual(first.status, 200);
    assert.strictEqual(first.body.id, 'prod_ARCHIVE1');
    assert.strictEqual(first.body.status, 'Archived');
    assert.strictEqual(first.body.name, 'Archive Me');
    assert.strictEqual(stripeState.products.get('prod_ARCHIVE1').active, false);

    const archiveWrite = findStripeWrite('products.update');
    assert.ok(archiveWrite, 'archive used a Stripe product update');
    assert.strictEqual(archiveWrite.args.params.active, false);
    assert.strictEqual(stripeState.prices.get('price_ARCHIVE1').active, true, 'historical prices remain intact');
    assert.strictEqual(stripeWrites().some((entry) => entry.method === 'products.del'), false, 'archive never deletes');

    clearStripeCalls();
    const second = await call(handlers.products, req('DELETE', { id: 'prod_ARCHIVE1' }));
    assert.strictEqual(second.status, 200);
    assert.strictEqual(second.body.status, 'Archived');
    assert.strictEqual(findStripeWrite('products.update'), undefined, 'repeated archive performs no second write');
  });

  await test('admin product writes validate input before touching Stripe or Supabase', async () => {
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    const cases = [
      validProduct({ name: 'ab' }),
      validProduct({ categoryId: 'not-a-uuid' }),
      validProduct({ price: 0 }),
      validProduct({ stock: -1 }),
      validProduct({ lowStockThreshold: -1 }),
      validProduct({ displayOrder: -1 }),
      validProduct({ displayOrder: '1.5' }),
      validProduct({ status: 'Archived' }),
      validProduct({ featured: 'yes' }),
      validProduct({ imageUrl: 'javascript:alert(1)' }),
    ];

    for (const body of cases) {
      const out = await call(handlers.products, req('POST', body, {
        origin: 'https://shop.example.test',
      }));
      assert.strictEqual(out.status, 400, JSON.stringify(body));
    }

    const badArchive = await call(handlers.products, req('DELETE', { id: 'not-a-product' }));
    assert.strictEqual(badArchive.status, 400);
    assert.strictEqual(stripeWrites().length, 0);
    assert.strictEqual(supabaseState.rpcCalls.length, 0);
  });

  await test('product mutations require an active administrator and same-origin requests', async () => {
    clearStripeCalls();
    const body = validProduct();
    const anonymous = await call(handlers.products, req('POST', body, { token: null }));
    assert.strictEqual(anonymous.status, 401);
    const outsider = await call(handlers.products, req('POST', body, { token: 'outsider-token' }));
    assert.strictEqual(outsider.status, 403);
    const crossOrigin = await call(handlers.products, req('POST', body, {
      origin: 'https://evil.example.test',
    }));
    assert.strictEqual(crossOrigin.status, 403);
    assert.strictEqual(stripeWrites().length, 0);
  });

  await test('missing Stripe write credentials return 503 without writing', async () => {
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    const writeKey = process.env.STRIPE_ADMIN_SECRET_KEY;
    delete process.env.STRIPE_ADMIN_SECRET_KEY;
    try {
      const out = await call(handlers.products, req('POST', validProduct({
        name: 'No write key product',
      }), {
        origin: 'https://shop.example.test',
      }));
      assert.strictEqual(out.status, 503);
      assert.ok(/STRIPE_ADMIN_SECRET_KEY/.test(out.body.error));
    } finally {
      process.env.STRIPE_ADMIN_SECRET_KEY = writeKey;
    }
    assert.strictEqual(stripeWrites().length, 0);
    assert.strictEqual(supabaseState.rpcCalls.length, 0);
  });

  await test('Stripe product-creation failures do not create price or database records', async () => {
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    stripeState.failures['write.products.create'] = new Error('Stripe product creation failed');

    const out = await call(handlers.products, req('POST', validProduct({
      name: 'Stripe failure product',
    }), {
      origin: 'https://shop.example.test',
    }));

    assert.strictEqual(out.status, 500);
    assert.strictEqual(findStripeWrite('prices.create'), undefined);
    assert.strictEqual(supabaseState.rpcCalls.length, 0);
  });

  await test('Supabase creation failures compensate by archiving Stripe product and price', async () => {
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    supabaseState.rpcErrors.create_product_metadata = { code: 'XX000', message: 'Database unavailable' };

    const out = await call(handlers.products, req('POST', validProduct({
      name: 'Database failure product',
      stock: 3,
    }), {
      origin: 'https://shop.example.test',
    }));

    assert.strictEqual(out.status, 500);
    const productCreate = findStripeWrite('products.create');
    assert.ok(productCreate);
    const createdId = Array.from(stripeState.products.values())
      .find((product) => product.name === 'Database failure product').id;
    assert.strictEqual(stripeState.products.get(createdId).active, false, 'Stripe product was compensated');
    const createdPrice = Array.from(stripeState.prices.values())
      .find((price) => price.product === createdId);
    assert.ok(createdPrice);
    assert.strictEqual(createdPrice.active, false, 'Stripe price was compensated');
    assert.strictEqual(supabaseState.productMetadata.has(createdId), false);
    assert.strictEqual(
      supabaseState.inventoryMovements.some((movement) => movement.stripe_product_id === createdId),
      false,
    );
  });

  await test('Supabase metadata-update failures are reported and leave the old price active', async () => {
    const fixture = seedAdminProduct('prod_DBFAIL', { price: 2400, stock: 4 });
    clearStripeCalls();
    supabaseState.tableErrors['product_metadata.update'] = { code: 'XX000', message: 'Database unavailable' };

    const out = await call(handlers.products, req('PATCH', validProduct({
      id: 'prod_DBFAIL',
      name: 'Database update failure',
      price: 3000,
      stock: 4,
    })));

    assert.strictEqual(out.status, 500);
    const replacement = Array.from(stripeState.prices.values())
      .find((price) => price.product === 'prod_DBFAIL' && price.unit_amount === 3000);
    assert.ok(replacement);
    assert.strictEqual(replacement.active, true);
    assert.strictEqual(stripeState.products.get('prod_DBFAIL').default_price, replacement.id);
    assert.strictEqual(stripeState.prices.get(fixture.priceId).active, true, 'old price was not archived');
  });

  await test('inventory failures during editing are reported through adjust_inventory', async () => {
    seedAdminProduct('prod_INVFAIL', { price: 1900, stock: 5 });
    clearStripeCalls();
    supabaseState.rpcCalls.length = 0;
    supabaseState.rpcErrors.adjust_inventory = { code: 'XX000', message: 'Inventory update failed' };

    const out = await call(handlers.products, req('PATCH', validProduct({
      id: 'prod_INVFAIL',
      name: 'Inventory failure',
      price: 1900,
      stock: 8,
    })));

    assert.strictEqual(out.status, 500);
    const inventory = supabaseState.rpcCalls.find((entry) => entry.name === 'adjust_inventory');
    assert.ok(inventory);
    assert.strictEqual(inventory.params.p_change, 3);
    assert.strictEqual(inventory.params.p_admin_user_id, 'user-admin');
  });

  await test('hidden products are excluded from public catalogue and detail results', async () => {
    seedAdminProduct('prod_HIDDEN1', {
      name: 'Hidden Product',
      price: 1000,
      metadata: { category: 'haircare', featured: 'true', hidden: 'true', display_order: '1' },
    });
    seedAdminProduct('prod_VISIBLE0', {
      name: 'Visible Product Without Hidden Metadata',
      price: 1100,
      metadata: { category: 'haircare', featured: 'true', display_order: '2' },
    });
    seedAdminProduct('prod_VISIBLEF', {
      name: 'Visible Product With False Hidden Metadata',
      price: 1200,
      metadata: { category: 'haircare', featured: 'false', hidden: 'false', display_order: '3' },
    });

    const catalogue = await call(publicHandlers.products, req('GET', undefined, {
      query: { limit: '200' },
    }));
    assert.strictEqual(catalogue.status, 200);
    const ids = catalogue.body.products.map((product) => product.id);
    assert.strictEqual(ids.includes('prod_HIDDEN1'), false, 'hidden product is not in the public catalogue');
    assert.strictEqual(ids.includes('prod_VISIBLE0'), true, 'absent hidden metadata remains visible');
    assert.strictEqual(ids.includes('prod_VISIBLEF'), true, 'false hidden metadata remains visible');

    const featured = await call(publicHandlers.products, req('GET', undefined, {
      query: { featured: 'true' },
    }));
    const featuredIds = featured.body.products.map((product) => product.id);
    assert.strictEqual(featuredIds.includes('prod_HIDDEN1'), false);
    assert.strictEqual(featuredIds.includes('prod_VISIBLE0'), true);

    const hiddenDetail = await call(publicHandlers.product, req('GET', undefined, {
      query: { id: 'prod_HIDDEN1' },
    }));
    assert.strictEqual(hiddenDetail.status, 404);

    const visibleDetail = await call(publicHandlers.product, req('GET', undefined, {
      query: { id: 'prod_VISIBLEF' },
    }));
    assert.strictEqual(visibleDetail.status, 200);
    assert.strictEqual(visibleDetail.body.id, 'prod_VISIBLEF');
  });

  await test('admin mutations reject missing and non-admin sessions', async () => {
    const body = { productId: 'prod_A1', change: 1, reason: 'Auth test' };
    const anonymous = await call(handlers.inventory, req('POST', body, { token: null }));
    assert.strictEqual(anonymous.status, 401);
    const outsider = await call(handlers.inventory, req('POST', body, { token: 'outsider-token' }));
    assert.strictEqual(outsider.status, 403);
  });

  await test('admin mutation rejects a cross-origin request', async () => {
    const out = await call(handlers.inventory, req('POST', { productId: 'prod_A1', change: 1, reason: 'Test' }, {
      origin: 'https://evil.example.test',
    }));
    assert.strictEqual(out.status, 403);
  });

  await test('categories are read from Supabase metadata', async () => {
    const out = await call(handlers.categories, req('GET'));
    assert.strictEqual(out.status, 200);
    assert.ok(Array.isArray(out.body), 'categories response is a plain array');
    assert.deepStrictEqual(
      Object.keys(out.body[0]).sort(),
      ['active', 'description', 'displayOrder', 'id', 'name', 'slug'],
      'category fields match the admin client type',
    );
    assert.strictEqual(out.body[0].name, 'Haircare');
  });

  await test('categories can be created without a client-provided id', async () => {
    supabaseState.calls.length = 0;
    const out = await call(handlers.categories, req('POST', {
      id: '',
      name: 'Bodycare',
      slug: 'bodycare',
      description: 'Body products',
      active: true,
      displayOrder: 3,
    }));
    assert.strictEqual(out.status, 201);
    assert.strictEqual(out.body.name, 'Bodycare');
    assert.strictEqual(out.body.displayOrder, 3);
    const insert = supabaseState.calls.find((item) => item.table === 'categories' && item.operation === 'insert');
    assert.ok(insert, 'category insert was recorded');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(insert.payload, 'id'), false);
    assert.strictEqual(insert.payload.slug, 'bodycare');
  });

  await test('orders expose verified orders with separate payment and fulfilment state', async () => {
    const out = await call(handlers.orders, req('GET'));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body[0].payment, 'Paid');
    assert.strictEqual(out.body[0].fulfilment, 'Processing');
    assert.strictEqual(out.body[0].lines[0].unitPrice, 2500);
  });

  await test('fulfilment updates accept only supported statuses', async () => {
    const bad = await call(handlers.orders, req('PATCH', { id: 'cs_test_admin123', fulfilmentStatus: 'Paid' }));
    assert.strictEqual(bad.status, 400);
    const good = await call(handlers.orders, req('PATCH', { id: 'cs_test_admin123', fulfilmentStatus: 'Shipped' }));
    assert.strictEqual(good.status, 200);
  });

  await test('inventory adjustment records a movement through the SQL function', async () => {
    seedAdminProduct('prod_INV1', { stock: 7 });
    supabaseState.rpcCalls.length = 0;
    const out = await call(handlers.inventory, req('POST', {
      productId: 'prod_INV1',
      change: -2,
      reason: 'Damaged stock',
    }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.quantityOnHand, 5);
    assert.strictEqual(supabaseState.rpcCalls.length, 1);
    assert.strictEqual(supabaseState.rpcCalls[0].name, 'adjust_inventory');
    assert.strictEqual(supabaseState.rpcCalls[0].params.p_change, -2);
    assert.strictEqual(supabaseState.rpcCalls[0].params.p_reason, 'Damaged stock');
    assert.strictEqual(supabaseState.rpcCalls[0].params.p_admin_user_id, 'user-admin');
  });

  await test('inventory adjustments validate input before calling the SQL function', async () => {
    const validBody = { productId: 'prod_A1', reason: 'Valid reason' };
    const cases = [
      { ...validBody, change: 0 },
      { ...validBody, change: 1.5 },
      { ...validBody, change: 1, reason: 'ab' },
      { ...validBody, change: 1, productId: 'not-a-product-id' },
      { ...validBody, change: 1, movementType: 'delete_everything' },
    ];
    supabaseState.rpcCalls.length = 0;
    for (const body of cases) {
      const out = await call(handlers.inventory, req('POST', body));
      assert.strictEqual(out.status, 400, JSON.stringify(body));
    }
    assert.strictEqual(supabaseState.rpcCalls.length, 0, 'invalid adjustments never reach the database function');
  });

  await test('inventory movement history is read-only', async () => {
    supabaseState.responders.admin_inventory_movements = {
      select: async () => ({
        data: [{
          id: '1',
          product_id: 'prod_A1',
          product_name: 'Alpha Oil',
          previous_quantity: 7,
          new_quantity: 5,
          change: -2,
          reason: 'Damaged stock',
          movement_type: 'manual_adjustment',
          created_at: '2026-01-03T00:00:00.000Z',
        }],
        error: null,
      }),
    };
    const out = await call(handlers.movements, req('GET'));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body[0].change, -2);
    assert.strictEqual(out.body[0].previousQuantity, 7);
    assert.strictEqual(out.body[0].newQuantity, 5);
  });

  await test('settings and profile updates are supported', async () => {
    const settings = await call(handlers.settings, req('PATCH', { defaultLowStockThreshold: 8 }));
    assert.strictEqual(settings.status, 200);
    const profile = await call(handlers.profile, req('PATCH', { username: 'administrator-updated' }));
    assert.strictEqual(profile.status, 200);
  });

  await test('product image uploads use a scoped signed URL', async () => {
    supabaseState.signedUploads.length = 0;
    const out = await call(handlers.productImage, req('POST', {
      productId: 'prod_A1',
      fileName: 'My Product.png',
      contentType: 'image/png',
      contentLength: 1024,
    }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(supabaseState.signedUploads[0].bucket, 'product-images');
    assert.ok(supabaseState.signedUploads[0].path.startsWith('prod_A1/'));
    assert.ok(out.body.publicUrl.startsWith('https://storage.example.test/'));
  });

  await test('product image signatures require an administrator', async () => {
    const body = {
      productId: 'prod_A1',
      fileName: 'My Product.png',
      contentType: 'image/png',
      contentLength: 1024,
    };
    supabaseState.signedUploads.length = 0;
    const anonymous = await call(handlers.productImage, req('POST', body, { token: null }));
    assert.strictEqual(anonymous.status, 401);
    const outsider = await call(handlers.productImage, req('POST', body, { token: 'outsider-token' }));
    assert.strictEqual(outsider.status, 403);
    assert.strictEqual(supabaseState.signedUploads.length, 0);
  });

  await test('vercel config routes /admin without changing storefront rewrites', () => {
    const config = JSON.parse(read('vercel.json'));
    const sources = config.rewrites.map((item) => item.source);
    assert.ok(sources.includes('/admin'));
    assert.ok(sources.includes('/admin/(.*)'));
    for (const route of ['/about', '/shop', '/contact', '/cart', '/faq']) {
      assert.ok(sources.includes(route), `storefront rewrite ${route} was preserved`);
    }
    assert.strictEqual(config.installCommand, 'npm install');
    assert.ok(config.headers.some((item) => item.source === '/api/admin/(.*)'));
  });

  await test('admin build output is isolated from the storefront', () => {
    const viteConfig = read('admin/vite.config.ts');
    assert.ok(viteConfig.includes("base: '/admin/dist/'"));
    assert.ok(viteConfig.includes("outDir: resolve(adminRoot, 'dist')"));
    assert.ok(fs.existsSync(path.join(ROOT, 'admin/index.html')));
    const gitignore = read('.gitignore');
    assert.ok(gitignore.includes('admin/dist/'));
  });

  await test('admin routing is path-based and includes the invitation route', () => {
    const router = read('admin/src/lib/router.ts');
    assert.ok(router.includes('window.location.pathname'));
    assert.ok(!router.includes('window.location.hash'));
    for (const route of ['login', 'forgot-password', 'reset-password', 'accept-invite']) {
      assert.ok(router.includes(route), `route ${route} exists`);
    }
    const shell = read('admin/src/components/Shell.tsx');
    assert.ok(shell.includes('ownerOnly: true'), 'owner-only navigation is declared');
    assert.ok(shell.includes('!item.ownerOnly || isOwner'), 'owner controls are hidden from administrators');
  });

  await test('inventory movement view does not bypass RLS', () => {
    const schema = read('supabase/migrations/0001_admin_schema.sql');
    assert.ok(schema.includes('with (security_invoker = true)'), 'view runs with caller permissions');
    assert.ok(/revoke all on public\.admin_inventory_movements from public, anon, authenticated;/.test(schema));
    assert.ok(/grant select on public\.admin_inventory_movements to service_role;/.test(schema));
    assert.ok(!schema.includes("errcode = 'PGRST116'"), 'invalid SQLSTATE removed');
    assert.ok(schema.includes("errcode = 'P0002'"), 'valid no-data SQLSTATE is used');
  });

  await test('dashboard loading keeps successful categories when another request fails', () => {
    const app = read('admin/src/App.tsx');
    assert.ok(app.includes('Promise.allSettled(['), 'dashboard requests settle independently');
    assert.ok(!app.includes('Promise.all(['), 'dashboard loading is no longer all-or-nothing');
    assert.ok(
      /if \(categoriesResult\.status === 'fulfilled'\) setCategories\(categoriesResult\.value\);\s*else setCategories\(\[\]\);/.test(app),
      'only a categories failure clears categories',
    );
    assert.ok(
      /if \(productsResult\.status === 'fulfilled'\) setProducts\(productsResult\.value\);\s*else setProducts\(\[\]\);/.test(app),
      'a products failure clears only products',
    );
    assert.ok(
      /if \(ordersResult\.status === 'fulfilled'\) setOrders\(ordersResult\.value\);\s*else setOrders\(\[\]\);/.test(app),
      'an orders failure clears only orders',
    );
    assert.ok(
      /if \(movementsResult\.status === 'fulfilled'\) setMovements\(movementsResult\.value\);\s*else setMovements\(\[\]\);/.test(app),
      'an inventory failure clears only movements',
    );
  });

  await test('failed UI actions do not close forms or confirmation modals', () => {
    const categories = read('admin/src/pages/Categories.tsx');
    assert.ok(categories.includes('if (saved) setEditing(null);'));
    assert.ok(categories.includes('if (removed) setDeleting(null);'));

    const inventory = read('admin/src/pages/Inventory.tsx');
    assert.ok(inventory.includes('if (adjusted) onClose();'));

    const products = read('admin/src/pages/Products.tsx');
    assert.ok(products.includes('if (archived) setArchiving(null);'));

    const app = read('admin/src/App.tsx');
    assert.ok(/await adminApi\.products\.(create|update)\(product\)[\s\S]*?setProductEditor\(null\)/.test(app));
    assert.ok(app.includes('notify(error instanceof Error ? error.message'));
  });

  await test('dashboard CSS is scoped and uses the approved Yehonam palette', () => {
    const css = read('admin/src/styles.css');
    const storefront = read('css/style.css');
    const officialColors = [
      '#147A45',
      '#E8B84B',
      '#F7DC86',
      '#12201A',
      '#1A2C23',
      '#22382C',
      '#ECE9DE',
      '#A9B1A7',
    ];
    for (const color of officialColors) {
      assert.ok(storefront.includes(color), `storefront palette color ${color} is official`);
      assert.ok(css.includes(color), `dashboard palette color ${color} is present`);
    }

    // Approved dashboard-only replacements and semantic variables.
    assert.ok(css.includes('--danger: #E08A7F'), 'approved coral replaces dashboard-only pink');
    assert.ok(css.includes('--success: var(--emerald)'), 'success reuses the emerald token');
    assert.ok(css.includes('--success-text: var(--text)'), 'success text is readable');
    assert.ok(css.includes('--warning: var(--light-gold)'), 'warning uses approved light gold');
    assert.ok(css.includes('--info: var(--muted-text)'), 'info uses approved muted text');
    assert.ok(css.includes('Derived alpha colours'), 'derived alpha colours are documented');
    assert.ok(css.includes('rgba(232, 184, 75, 0.18)'), 'official gold accent is present');
    assert.ok(!/:root\s*\{|^\s*body\s*\{|^\s*\*\s*\{/m.test(css), 'no global storefront selectors');

    const rejectedPalette = [
      '#F0A79F', '#6FD99B', '#7A2A24', '#0E6B3B',
      '#D4AF37', '#FFF5E6', '#004D2B', '#0B2419', '#F5D88A',
      '#171513', '#EEE9E0', '#E28E36', '#1E150D', '#F6F2E9', '#E5DCCB',
      '#CC7A26', '#6F6457', '#B3432E', '#5E6B3A', '#8A4A12', '#E9E2D4',
      '#F5E6C8', '#F3D9D2', '#F9E3CC', '#EADFCF', '#5B4630',
    ];
    for (const color of rejectedPalette) {
      assert.ok(!css.toUpperCase().includes(color.toUpperCase()), `rejected palette color ${color} was removed`);
    }
  });

  await test('production dashboard source has no mock data or secret references', () => {
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'admin/src/data/mockData.ts')), false);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'admin/src/services/api.ts')), false);

    const client = readAdminSources();
    const supabaseClient = read('admin/src/lib/supabase.ts');
    assert.ok(!/STRIPE_SECRET|STRIPE_ADMIN_SECRET|SUPABASE_SERVICE_ROLE/i.test(client), 'the browser source has no server secrets');
    assert.ok(!/VITE_STRIPE/i.test(client), 'no Stripe key is exposed through Vite');
    assert.ok(supabaseClient.includes('VITE_SUPABASE_URL'));
    assert.ok(supabaseClient.includes('VITE_SUPABASE_ANON_KEY'));

    const productSource = read('lib/admin/handlers/products.js');
    assert.ok(productSource.includes('getStripeAdminWrite'), 'writes use the dedicated admin write credential');
    assert.ok(productSource.includes('getStripeRead'), 'reads use the read credential');
    assert.ok(productSource.includes('p_admin_user_id: admin.userId'), 'inventory uses the authenticated admin id');
    assert.ok(!productSource.includes('body.adminUserId'), 'the browser cannot supply the inventory administrator id');
    assert.ok(productSource.includes('active: true'), 'new prices are explicitly active');
    assert.ok(productSource.includes("currency: 'usd'"), 'new prices are explicitly USD');
    assert.ok(productSource.includes('default_price'), 'the default price is assigned through Stripe');
    assert.ok(productSource.includes('active: false'), 'archiving uses active false');
    assert.ok(!/products\.del\s*\(/.test(productSource), 'products are never permanently deleted');

    const types = read('admin/src/data/types.ts');
    const productsUi = read('admin/src/pages/Products.tsx');
    assert.ok(types.includes('displayOrder: number'));
    assert.ok(productsUi.includes('Display order'));

    const adminDirForRoutes = path.join(ROOT, 'api/admin');
    const adminRouteFiles = [
      ...(fs.existsSync(adminDirForRoutes)
        ? fs.readdirSync(adminDirForRoutes).filter((name) => name.endsWith('.js')).map((name) => path.join(ROOT, 'api/admin', name))
        : []),
      ...(fs.existsSync(path.join(ROOT, 'api/admin.js')) ? [path.join(ROOT, 'api/admin.js')] : []),
      ...fs.readdirSync(path.join(ROOT, 'lib/admin/handlers')).flatMap((name) => {
        const full = path.join(ROOT, 'lib/admin/handlers', name);
        if (fs.statSync(full).isDirectory()) {
          return fs.readdirSync(full).filter((child) => child.endsWith('.js')).map((child) => path.join(full, child));
        }
        return name.endsWith('.js') ? [full] : [];
      }),
    ];
    const adminRoutes = adminRouteFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    assert.ok(adminRoutes.includes('stripe.products.create') || productSource.includes('stripe.products.create'));
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'api/admin/register.js')), false);
    assert.ok(fs.existsSync(path.join(ROOT, 'api/admin.js')), 'consolidated admin entry point exists');
  });


  // ---- Added in the audit ----

  await test('product edits send the new name and description to Stripe (regression guard)', async () => {
    seedAdminProduct('prod_NAMEGUARD', { name: 'Before', description: 'Old text', price: 1500, stock: 3 });
    clearStripeCalls();
    const out = await call(handlers.products, req('PATCH', validProduct({
      id: 'prod_NAMEGUARD', name: 'After', description: '', price: 1500, stock: 3, displayOrder: 2,
    }), { origin: 'https://shop.example.test' }));
    assert.strictEqual(out.status, 200, JSON.stringify(out.body));
    const update = findStripeWrite('products.update');
    assert.strictEqual(update.args.params.name, 'After', 'name must reach Stripe');
    assert.strictEqual(update.args.params.description, '', 'an emptied description clears it in Stripe');
    assert.strictEqual(stripeState.products.get('prod_NAMEGUARD').name, 'After');
  });

  await test('categories require a valid slug', async () => {
    for (const slug of [undefined, '', 'Bad Slug', 'under_score', 'a'.repeat(41)]) {
      const out = await call(handlers.categories, req('POST', { name: 'No slug', slug, active: true, displayOrder: 1 }));
      assert.strictEqual(out.status, 400, `slug ${JSON.stringify(slug)}`);
    }
  });

  await test('orders report the amount charged, the discount and any stock shortfall', async () => {
    const out = await call(handlers.orders, req('GET'));
    assert.strictEqual(out.status, 200);
    const order = out.body[0];
    assert.strictEqual(order.amountTotal, 2000, 'charged total, not the line price (2500)');
    assert.strictEqual(order.amountDiscount, 500);
    assert.strictEqual(order.inventoryShortfall, 1);
    assert.strictEqual(order.lines[0].inventoryShortfall, 1);
  });

  await test('the dashboard order total prefers the charged amount (static check of admin/src/utils.ts)', async () => {
    const source = fs.readFileSync(path.join(ROOT, 'admin/src/utils.ts'), 'utf8');
    assert.ok(/orderTotal[\s\S]{0,200}amountTotal/.test(source), 'orderTotal reads amountTotal');
  });

  await test('an adjustment that would make stock negative returns 409, not a generic 500', async () => {
    seedAdminProduct('prod_NEG', { stock: 1 });
    const out = await call(handlers.inventory, req('POST', { productId: 'prod_NEG', change: -5, reason: 'Too many' }));
    assert.strictEqual(out.status, 409);
    assert.ok(/stock/i.test(out.body.error), out.body.error);
  });

  const withProcessEnv = async (overrides, fn) => {
    const saved = {};
    for (const [key, value] of Object.entries(overrides)) {
      saved[key] = process.env[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    try { return await fn(); } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  };
  const siteUrl = require(path.join(ROOT, 'lib/site-url.js'));

  await test('Production admin origins: SITE_URL, VERCEL_URL and the project production domain', async () => {
    await withProcessEnv({ VERCEL_ENV: 'production', SITE_URL: 'https://yehonam.com', VERCEL_URL: 'yehonam-abc.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'www.yehonam.com', VERCEL_BRANCH_URL: undefined }, () => {
      assert.strictEqual(siteUrl.adminSiteOrigin(), 'https://yehonam.com');
      assert.deepStrictEqual(siteUrl.allowedAdminOrigins().sort(), ['https://www.yehonam.com', 'https://yehonam-abc.vercel.app', 'https://yehonam.com'].sort());
    });
  });

  await test('Preview admin origins ignore SITE_URL so invitations cannot point at Production', async () => {
    await withProcessEnv({ VERCEL_ENV: 'preview', SITE_URL: 'https://yehonam.com', VERCEL_URL: 'yehonam-abc.vercel.app', VERCEL_BRANCH_URL: 'yehonam-git-feature.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'yehonam.com' }, () => {
      assert.strictEqual(siteUrl.adminSiteOrigin(), 'https://yehonam-abc.vercel.app');
      const allowed = siteUrl.allowedAdminOrigins();
      assert.ok(allowed.includes('https://yehonam-git-feature.vercel.app'));
      assert.ok(allowed.includes('https://yehonam-abc.vercel.app'));
      assert.strictEqual(allowed.includes('https://yehonam.com'), false);
    });
  });

  await test('local admin origin is SITE_URL; garbage values are rejected', async () => {
    await withProcessEnv({ VERCEL_ENV: undefined, SITE_URL: 'http://localhost:3000', VERCEL_URL: undefined }, () => {
      assert.strictEqual(siteUrl.adminSiteOrigin(), 'http://localhost:3000');
    });
    await withProcessEnv({ VERCEL_ENV: undefined, SITE_URL: 'not a url', VERCEL_URL: undefined }, () => {
      assert.strictEqual(siteUrl.adminSiteOrigin(), null);
      assert.deepStrictEqual(siteUrl.allowedAdminOrigins(), []);
    });
    await withProcessEnv({ VERCEL_ENV: 'preview', VERCEL_URL: 'evil.com/path?x=1', VERCEL_BRANCH_URL: undefined }, () => {
      assert.strictEqual(siteUrl.adminSiteOrigin(), null);
    });
  });

  await test('an admin write from a Preview branch alias is accepted in Preview, a Production origin is not', async () => {
    await withProcessEnv({ VERCEL_ENV: 'preview', SITE_URL: 'https://yehonam.com', VERCEL_URL: 'yehonam-abc.vercel.app', VERCEL_BRANCH_URL: 'yehonam-git-feature.vercel.app' }, async () => {
      const good = await call(handlers.inventory, req('POST', { productId: 'prod_A1', change: 1, reason: 'Test' }, { origin: 'https://yehonam-git-feature.vercel.app' }));
      assert.notStrictEqual(good.status, 403);
      const bad = await call(handlers.inventory, req('POST', { productId: 'prod_A1', change: 1, reason: 'Test' }, { origin: 'https://yehonam.com' }));
      assert.strictEqual(bad.status, 403);
    });
  });

  console.log(results.join('\n'));
  const failed = results.filter((line) => line.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
