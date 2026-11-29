const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

// Clearly non-production addresses used only by the test harness.
const OWNER_EMAIL = 'owner.placeholder@example.test';
const UNAUTHORISED_EMAIL = 'not-approved@example.test';

const stripeMock = {
  writeCalls: [],
  products: {
    list: async () => ({
      data: [
        {
          id: 'prod_A1',
          name: 'Alpha Oil',
          description: 'Alpha',
          images: ['https://cdn.example.test/alpha.jpg'],
          active: true,
          created: 100,
          metadata: { category: 'haircare' },
          default_price: 'price_A1',
        },
        {
          id: 'prod_B1',
          name: 'Beta Bar',
          description: 'Beta',
          images: [],
          active: true,
          created: 200,
          metadata: {},
          default_price: null,
        },
        {
          id: 'prod_C1',
          name: 'Archived Oil',
          description: 'Old',
          images: [],
          active: false,
          created: 50,
          metadata: {},
          default_price: null,
        },
      ],
      has_more: false,
    }),
    create: async (params) => { stripeMock.writeCalls.push(['product.create', params]); return {}; },
    update: async (params) => { stripeMock.writeCalls.push(['product.update', params]); return {}; },
  },
  prices: {
    list: async () => ({
      data: [
        {
          id: 'price_A1',
          product: 'prod_A1',
          active: true,
          type: 'one_time',
          currency: 'usd',
          unit_amount: 2500,
          nickname: '',
          metadata: {},
          recurring: null,
        },
      ],
      has_more: false,
    }),
    create: async (params) => { stripeMock.writeCalls.push(['price.create', params]); return {}; },
    update: async (params) => { stripeMock.writeCalls.push(['price.update', params]); return {}; },
  },
};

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
  invites: [],
  signedUploads: [],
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
      select: async ({ mode }) => {
        const rows = [
          {
            stripe_product_id: 'prod_A1',
            product_name: 'Alpha Oil',
            category_id: null,
            stock: 7,
            low_stock_threshold: 3,
            featured: true,
            hidden: false,
            image_url: null,
            display_order: 1,
            updated_at: '2026-01-01T00:00:00.000Z',
          },
          {
            stripe_product_id: 'prod_B1',
            product_name: 'Beta Bar',
            category_id: null,
            stock: 2,
            low_stock_threshold: 5,
            featured: false,
            hidden: true,
            image_url: null,
            display_order: 2,
            updated_at: '2026-01-01T00:00:00.000Z',
          },
          {
            stripe_product_id: 'prod_C1',
            product_name: 'Archived Oil',
            category_id: null,
            stock: 0,
            low_stock_threshold: 5,
            featured: false,
            hidden: false,
            image_url: null,
            display_order: 3,
            updated_at: '2026-01-01T00:00:00.000Z',
          },
        ];
        return { data: mode === 'then' ? rows : rows[0], error: null };
      },
    },
    categories: {
      select: async () => ({
        data: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Haircare', description: '', active: true, display_order: 1 }],
        error: null,
      }),
      insert: async ({ payload }) => ({
        data: {
          id: '22222222-2222-4222-8222-222222222222',
          name: payload.name,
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
          amount_total: 2500,
        }],
        error: null,
      }),
      update: async () => ({ data: { id: 'cs_test_admin123' }, error: null }),
    },
    order_lines: {
      select: async () => ({
        data: [{ order_id: 'cs_test_admin123', product_id: 'prod_A1', name: 'Alpha Oil', quantity: 1, unit_price: 2500 }],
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
    supabaseState.rpcCalls.push({ name, params });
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
  if (request === 'stripe') return () => stripeMock;
  if (request === '@supabase/supabase-js') return { createClient: () => supabaseMock };
  return originalLoad.call(this, request, parent, isMain);
};

process.env.SUPABASE_URL = 'https://project.supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-mock';
process.env.SITE_URL = 'https://shop.example.test';
process.env.STRIPE_SECRET_KEY = 'sk_test_mock_key';

const adminApi = require(path.join(ROOT, 'lib/admin-api.js'));

const handlers = {
  session: require(path.join(ROOT, 'api/admin/session.js')),
  products: require(path.join(ROOT, 'api/admin/products.js')),
  categories: require(path.join(ROOT, 'api/admin/categories.js')),
  orders: require(path.join(ROOT, 'api/admin/orders.js')),
  inventory: require(path.join(ROOT, 'api/admin/inventory.js')),
  movements: require(path.join(ROOT, 'api/admin/inventory-movements.js')),
  settings: require(path.join(ROOT, 'api/admin/settings.js')),
  profile: require(path.join(ROOT, 'api/admin/profile.js')),
  productImage: require(path.join(ROOT, 'api/admin/product-image.js')),
};

const adminApiRequests = [
  ['session', handlers.session, 'GET', undefined],
  ['products', handlers.products, 'GET', undefined],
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
    for (const [name, handler, method, body] of adminApiRequests) {
      const out = await call(handler, req(method, body, { token: null }));
      assert.strictEqual(out.status, 401, `${name} accepted an unauthenticated request`);
    }
  });

  await test('an unauthorised email cannot be provisioned or access admin APIs', async () => {
    for (const [name, handler, method, body] of adminApiRequests) {
      const out = await call(handler, req(method, body, { token: 'unauthorised-email-token' }));
      assert.strictEqual(out.status, 403, `${name} accepted an unapproved email address`);
    }
    assert.strictEqual(supabaseState.invites.length, 0, 'no administrator was provisioned');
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

    const serverSources = fs.readdirSync(path.join(ROOT, 'api/admin'))
      .filter((name) => name.endsWith('.js'))
      .map((name) => read(path.join('api/admin', name)))
      .join('\n');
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
    assert.strictEqual(beta.status, 'Hidden');
    assert.strictEqual(beta.price, 0);
    assert.strictEqual(archived.status, 'Archived');
  });

  await test('admin product writes return 501 and perform no Stripe write', async () => {
    stripeMock.writeCalls.length = 0;
    const out = await call(handlers.products, req('POST', { name: 'New product' }, {
      origin: 'https://shop.example.test',
    }));
    assert.strictEqual(out.status, 501);
    assert.strictEqual(stripeMock.writeCalls.length, 0);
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
    assert.strictEqual(out.body[0].name, 'Haircare');
  });

  await test('categories can be created without a client-provided id', async () => {
    supabaseState.calls.length = 0;
    const out = await call(handlers.categories, req('POST', {
      id: '',
      name: 'Bodycare',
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
    supabaseState.rpcCalls.length = 0;
    const out = await call(handlers.inventory, req('POST', {
      productId: 'prod_A1',
      change: -2,
      reason: 'Damaged stock',
    }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.quantityOnHand, 5);
    assert.strictEqual(supabaseState.rpcCalls.length, 1);
    assert.strictEqual(supabaseState.rpcCalls[0].name, 'adjust_inventory');
    assert.strictEqual(supabaseState.rpcCalls[0].params.p_change, -2);
    assert.strictEqual(supabaseState.rpcCalls[0].params.p_reason, 'Damaged stock');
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

    const client = read('admin/src/lib/api.ts');
    const supabaseClient = read('admin/src/lib/supabase.ts');
    assert.ok(!/STRIPE_SECRET|SUPABASE_SERVICE_ROLE/i.test(client + supabaseClient));
    assert.ok(supabaseClient.includes('VITE_SUPABASE_URL'));
    assert.ok(supabaseClient.includes('VITE_SUPABASE_ANON_KEY'));

    const adminRoutes = fs.readdirSync(path.join(ROOT, 'api/admin'))
      .map((name) => path.join(ROOT, 'api/admin', name))
      .filter((file) => file.endsWith('.js'))
      .map((file) => fs.readFileSync(file, 'utf8'))
      .join('\n');
    assert.ok(!/products\.create|products\.update|prices\.create|prices\.update|prices\.del/i.test(adminRoutes));
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'api/admin/register.js')), false);
  });

  console.log(results.join('\n'));
  const failed = results.filter((line) => line.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
