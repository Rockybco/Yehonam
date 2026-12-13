const assert = require('assert');
const Module = require('module');
const { PassThrough } = require('stream');
const path = require('path');

// Repo root — works regardless of where this file is run from.
const ROOT = path.resolve(__dirname, '..');

const products = [
  {
    id: 'prod_A1', name: 'Alpha Oil', description: 'Alpha', images: ['https://cdn.example.com/a.jpg'],
    active: true, created: 100, metadata: { category: 'haircare', featured: 'true', display_order: '2' },
    default_price: 'price_A1',
  },
  {
    id: 'prod_B1', name: 'Beta Bar', description: 'Beta', images: [], active: true, created: 200,
    metadata: { category: 'bodycare', featured: 'false', display_order: '1' },
    default_price: 'price_B_off',
  },
  {
    id: 'prod_C1', name: 'Gamma None', description: 'Gamma', images: [], active: true, created: 300,
    metadata: { category: 'bodycare', featured: 'true', display_order: '3' },
    default_price: null,
  },
  {
    id: 'prod_D1', name: 'Archived', description: 'Old', images: [], active: false, created: 50,
    metadata: { category: 'haircare' }, default_price: 'price_A1',
  },
];

const prices = [
  { id: 'price_A1', product: 'prod_A1', active: true, type: 'one_time', currency: 'usd', unit_amount: 2500, nickname: '100 ml', metadata: {}, recurring: null },
  { id: 'price_A2', product: 'prod_A1', active: true, type: 'one_time', currency: 'usd', unit_amount: 4500, nickname: '250 ml', metadata: {}, recurring: null },
  { id: 'price_B_off', product: 'prod_B1', active: false, type: 'one_time', currency: 'usd', unit_amount: 1200, nickname: '', metadata: {}, recurring: null },
  { id: 'price_B1', product: 'prod_B1', active: true, type: 'one_time', currency: 'usd', unit_amount: 1500, nickname: '', metadata: { size: 'Large' }, recurring: null },
  { id: 'price_B2', product: 'prod_B1', active: true, type: 'one_time', currency: 'usd', unit_amount: 1300, nickname: '', metadata: {}, recurring: null },
  { id: 'price_EUR', product: 'prod_A1', active: true, type: 'one_time', currency: 'eur', unit_amount: 2200, nickname: 'Euro', metadata: {}, recurring: null },
  { id: 'price_REC', product: 'prod_A1', active: true, type: 'recurring', currency: 'usd', unit_amount: 2200, nickname: 'Monthly', metadata: {}, recurring: { interval: 'month' } },
  { id: 'price_C1', product: 'prod_C1', active: false, type: 'one_time', currency: 'usd', unit_amount: 1000, nickname: '', metadata: {}, recurring: null },
];

const stripeMock = {
  capturedSession: null,
  paymentIntentUpdates: [],
  prices: {
    retrieve: async () => { throw new Error('not set'); },
    list: async () => ({ data: [], has_more: false }),
  },
  products: {
    retrieve: async () => { throw new Error('not set'); },
    list: async () => ({ data: [], has_more: false }),
  },
  checkout: {
    sessions: {
      create: async (params) => {
        stripeMock.capturedSession = params;
        return { id: 'cs_test_mock', url: 'https://checkout.example.test/cs_test_mock' };
      },
      retrieve: async () => { throw new Error('not set'); },
    },
  },
  paymentIntents: {
    update: async (id, params) => {
      stripeMock.paymentIntentUpdates.push({ id, params });
      return { id, ...params };
    },
  },
  webhooks: {
    constructEvent: (raw, signature, secret) => {
      assert.strictEqual(secret, 'whsec_test');
      if (signature !== 'valid-signature') throw new Error('Invalid signature');
      return JSON.parse(raw.toString());
    },
  },
};

const emailMock = {
  sent: [],
  failNext: false,
  createTransport: (options) => ({
    sendMail: async (mail) => {
      if (emailMock.failNext) {
        emailMock.failNext = false;
        throw new Error('SMTP relay down');
      }
      emailMock.sent.push({ ...mail });
      return { accepted: ['buyer@example.com'], response: '250 OK' };
    },
  }),
};

const supabaseState = {
  rpcCalls: [],
  rpcResult: true,
  rpcError: null,
  // product_metadata rows used by the stock lookup: productId -> { stock, low_stock_threshold }
  stock: new Map(),
  stockError: null,
  stockQueries: [],
};

const supabaseMock = {
  rpc: async (name, params) => {
    supabaseState.rpcCalls.push({
      name,
      params: JSON.parse(JSON.stringify(params)),
    });
    if (supabaseState.rpcError) throw supabaseState.rpcError;
    return { data: supabaseState.rpcResult, error: null };
  },
  // Only the stock lookup (product_metadata ... .in()) is supported.
  from: (table) => ({
     update: (values) => ({
      eq: async (column, value) => {
        supabaseState.refundUpdates = supabaseState.refundUpdates || [];
        supabaseState.refundUpdates.push({ table, values, column, value });
        return { data: null, error: null };
      },
    }),
    select: () => ({
      in: async (column, ids) => {
        supabaseState.stockQueries.push({ table, column, ids: [...ids] });
        if (supabaseState.stockError) return { data: null, error: supabaseState.stockError };
        const rows = ids
          .filter((id) => supabaseState.stock.has(id))
          .map((id) => ({ stripe_product_id: id, ...supabaseState.stock.get(id) }));
        return { data: rows, error: null };
      },
    }),
  }),
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'stripe') return () => stripeMock;
  if (request === 'nodemailer') return emailMock;
  if (request === '@supabase/supabase-js') return { createClient: () => supabaseMock };
  return originalLoad.call(this, request, parent, isMain);
};

process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
process.env.SITE_URL = 'https://shop.example.test';
process.env.SUPABASE_URL = 'https://project.example.test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';

// Keep URL-selection tests deterministic when the test suite runs inside a
// Vercel Preview build. Individual tests set these explicitly when needed.
delete process.env.VERCEL_ENV;
delete process.env.VERCEL_URL;

const handlers = {
  checkout: require(path.join(ROOT, 'api/create-checkout.js')),
  products: require(path.join(ROOT, 'api/get-products.js')),
  product: require(path.join(ROOT, 'api/get-product.js')),
  verify: require(path.join(ROOT, 'api/verify-order.js')),
  webhook: require(path.join(ROOT, 'api/webhook.js')),
};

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

function reqBody(method, body, query = {}) {
  return { method, body, query, headers: {} };
}

async function call(handler, req) {
  const res = makeRes();
  await handler(req, res);
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

async function withEnv(overrides, fn) {
  const saved = {};
  for (const [key, value] of Object.entries(overrides)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function paginate(data, params, pageSize = 2) {
  const start = params.starting_after
    ? data.findIndex((item) => item.id === params.starting_after) + 1
    : 0;
  const page = data.slice(start, start + pageSize);
  return { data: page, has_more: start + pageSize < data.length };
}

function priceForCheckout(id, overrides = {}) {
  const base = prices.find((price) => price.id === id) || {
    id, product: 'prod_A1', active: true, type: 'one_time', currency: 'usd',
    unit_amount: 1000, nickname: '', metadata: {}, recurring: null,
  };
  return { ...base, ...overrides, product: { id: 'prod_A1', active: true, deleted: false } };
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

  await test('create-checkout rejects invalid quantity', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 0 }] }));
    assert.strictEqual(out.status, 400);
  });

  await test('create-checkout rejects more than 10 per line', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 11 }] }));
    assert.strictEqual(out.status, 400);
  });

  await test('create-checkout rejects duplicate lines exceeding limit', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
    const out = await call(handlers.checkout, reqBody('POST', {
      items: [{ priceId: 'price_A1', quantity: 6 }, { priceId: 'price_A1', quantity: 6 }],
    }));
    assert.strictEqual(out.status, 400);
  });

  await test('create-checkout rejects inactive price', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id, { active: false });
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 1 }] }));
    assert.strictEqual(out.status, 400);
  });

  await test('create-checkout rejects recurring price', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id, { type: 'recurring', recurring: { interval: 'month' } });
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 1 }] }));
    assert.strictEqual(out.status, 400);
  });

  await test('create-checkout rejects non-USD price', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id, { currency: 'eur' });
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_EUR', quantity: 1 }] }));
    assert.strictEqual(out.status, 400);
  });

  await test('create-checkout rejects inactive product', async () => {
    stripeMock.prices.retrieve = async (id) => ({ ...priceForCheckout(id), product: { id: 'prod_A1', active: false } });
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 1 }] }));
    assert.strictEqual(out.status, 400);
  });

  await test('create-checkout accepts valid items and ignores client URLs', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
    const out = await call(handlers.checkout, reqBody('POST', {
      items: [{ priceId: 'price_A1', quantity: 2 }, { priceId: 'price_A2', quantity: 1 }],
      success_url: 'https://evil.example/steal',
      cancel_url: 'https://evil.example/cancel',
    }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.url, 'https://checkout.example.test/cs_test_mock');
    assert.strictEqual(stripeMock.capturedSession.success_url, 'https://shop.example.test/confirmation.html?session_id={CHECKOUT_SESSION_ID}');
    assert.strictEqual(stripeMock.capturedSession.cancel_url, 'https://shop.example.test/cart.html');
    assert.strictEqual(stripeMock.capturedSession.line_items.length, 2);
    assert.strictEqual(stripeMock.capturedSession.metadata.total_quantity, '3');
  });

  await test('create-checkout uses the Preview deployment origin for success and cancel URLs', async () => {
    await withEnv({
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'yehonam-git-feature-team.vercel.app',
      SITE_URL: 'https://yehonam.com',
    }, async () => {
      stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
      stripeMock.capturedSession = null;

      const req = reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 1 }] });
      req.headers = { host: 'evil.example', 'x-forwarded-host': 'evil.example' };
      const out = await call(handlers.checkout, req);

      assert.strictEqual(out.status, 200);
      assert.strictEqual(
        stripeMock.capturedSession.success_url,
        'https://yehonam-git-feature-team.vercel.app/confirmation.html?session_id={CHECKOUT_SESSION_ID}'
      );
      assert.strictEqual(
        stripeMock.capturedSession.cancel_url,
        'https://yehonam-git-feature-team.vercel.app/cart.html'
      );
    });
  });

  await test('create-checkout fails closed when Preview deployment URL is missing', async () => {
    await withEnv({
      VERCEL_ENV: 'preview',
      VERCEL_URL: undefined,
      SITE_URL: 'https://yehonam.com',
    }, async () => {
      stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
      stripeMock.capturedSession = null;

      const out = await call(handlers.checkout, reqBody('POST', {
        items: [{ priceId: 'price_A1', quantity: 1 }],
      }));

      assert.strictEqual(out.status, 503);
      assert.strictEqual(stripeMock.capturedSession, null);
    });
  });

  await test('create-checkout rejects an invalid Preview deployment URL', async () => {
    await withEnv({
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'https://evil.example/checkout',
      SITE_URL: 'https://yehonam.com',
    }, async () => {
      stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
      stripeMock.capturedSession = null;

      const out = await call(handlers.checkout, reqBody('POST', {
        items: [{ priceId: 'price_A1', quantity: 1 }],
      }));

      assert.strictEqual(out.status, 503);
      assert.strictEqual(stripeMock.capturedSession, null);
    });
  });

  await test('create-checkout uses canonical Production origin and ignores SITE_URL/VERCEL_URL', async () => {
    await withEnv({
      VERCEL_ENV: 'production',
      VERCEL_URL: 'preview-should-not-be-used.vercel.app',
      SITE_URL: 'https://wrong.example',
    }, async () => {
      stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
      stripeMock.capturedSession = null;

      const out = await call(handlers.checkout, reqBody('POST', {
        items: [{ priceId: 'price_A1', quantity: 1 }],
      }));

      assert.strictEqual(out.status, 200);
      assert.strictEqual(
        stripeMock.capturedSession.success_url,
        'https://yehonam.com/confirmation.html?session_id={CHECKOUT_SESSION_ID}'
      );
      assert.strictEqual(stripeMock.capturedSession.cancel_url, 'https://yehonam.com/cart.html');
    });
  });

  await test('create-checkout falls back to canonical Production origin when SITE_URL is missing', async () => {
    await withEnv({
      VERCEL_ENV: 'production',
      VERCEL_URL: 'preview-should-not-be-used.vercel.app',
      SITE_URL: undefined,
    }, async () => {
      stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
      stripeMock.capturedSession = null;

      const out = await call(handlers.checkout, reqBody('POST', {
        items: [{ priceId: 'price_A1', quantity: 1 }],
      }));

      assert.strictEqual(out.status, 200);
      assert.strictEqual(
        stripeMock.capturedSession.success_url,
        'https://yehonam.com/confirmation.html?session_id={CHECKOUT_SESSION_ID}'
      );
      assert.strictEqual(stripeMock.capturedSession.cancel_url, 'https://yehonam.com/cart.html');
    });
  });

  await test('create-checkout collects the shipping address without shipping options', async () => {
    stripeMock.prices.retrieve = async (id) => priceForCheckout(id);
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 1 }] }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual('shipping_options' in stripeMock.capturedSession, false);
    assert.strictEqual(stripeMock.capturedSession.shipping_options, undefined);
    assert.ok(stripeMock.capturedSession.shipping_address_collection);
    const allowed = stripeMock.capturedSession.shipping_address_collection.allowed_countries;
    assert.ok(Array.isArray(allowed));
    assert.ok(allowed.includes('US'));
  });

  await test('create-checkout rejects missing configuration', async () => {
    const key = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    const out = await call(handlers.checkout, reqBody('POST', { items: [{ priceId: 'price_A1', quantity: 1 }] }));
    process.env.STRIPE_SECRET_KEY = key;
    assert.strictEqual(out.status, 503);
  });

  await test('get-products paginates and skips unpurchasable products', async () => {
    stripeMock.products.list = async (params) => paginate(products, params);
    stripeMock.prices.list = async (params) => paginate(prices, params);
    const out = await call(handlers.products, reqBody('GET', null, {}));
    assert.strictEqual(out.status, 200);
    assert.deepStrictEqual(out.body.products.map((p) => p.id), ['prod_B1', 'prod_A1']);
    const beta = out.body.products.find((p) => p.id === 'prod_B1');
    assert.strictEqual(beta.priceId, 'price_B2');
    assert.strictEqual(beta.price, 1300);
    assert.strictEqual(beta.priceIsFrom, true);
    assert.strictEqual(beta.variants.length, 2);
    assert.deepStrictEqual(beta.variants.map((v) => v.priceId), ['price_B2', 'price_B1']);
    assert.strictEqual(beta.variants[1].label, 'Large');
  });

  await test('get-products applies category and featured filters', async () => {
    stripeMock.products.list = async (params) => paginate(products, params);
    stripeMock.prices.list = async (params) => paginate(prices, params);
    const category = await call(handlers.products, reqBody('GET', null, { category: 'haircare' }));
    assert.deepStrictEqual(category.body.products.map((p) => p.id), ['prod_A1']);
    const featured = await call(handlers.products, reqBody('GET', null, { featured: 'true' }));
    assert.deepStrictEqual(featured.body.products.map((p) => p.id), ['prod_A1']);
  });

  await test('get-products respects limit', async () => {
    stripeMock.products.list = async (params) => paginate(products, params);
    stripeMock.prices.list = async (params) => paginate(prices, params);
    const out = await call(handlers.products, reqBody('GET', null, { limit: '1' }));
    assert.strictEqual(out.body.products.length, 1);
  });

  await test('get-products excludes only explicitly hidden products', async () => {
    const hidden = {
      ...products[0],
      id: 'prod_HIDDEN1',
      name: 'Hidden Product',
      metadata: { category: 'haircare', hidden: 'true' },
      default_price: 'price_H1',
    };
    const visibleAbsent = {
      ...products[0],
      id: 'prod_VISIBLE0',
      name: 'Visible Product Without Hidden Metadata',
      metadata: { category: 'haircare' },
      default_price: 'price_V0',
    };
    const visibleFalse = {
      ...products[0],
      id: 'prod_VISIBLE1',
      name: 'Visible Product With False Hidden Metadata',
      metadata: { category: 'haircare', hidden: 'false' },
      default_price: 'price_V1',
    };
    const hiddenPrices = [
      { id: 'price_H1', product: 'prod_HIDDEN1', active: true, type: 'one_time', currency: 'usd', unit_amount: 1000, nickname: '', metadata: {}, recurring: null },
      { id: 'price_V0', product: 'prod_VISIBLE0', active: true, type: 'one_time', currency: 'usd', unit_amount: 1100, nickname: '', metadata: {}, recurring: null },
      { id: 'price_V1', product: 'prod_VISIBLE1', active: true, type: 'one_time', currency: 'usd', unit_amount: 1200, nickname: '', metadata: {}, recurring: null },
    ];
    const allProducts = [...products, hidden, visibleAbsent, visibleFalse];
    const allPrices = [...prices, ...hiddenPrices];
    stripeMock.products.list = async (params) => paginate(allProducts, params, 20);
    stripeMock.prices.list = async (params) => paginate(allPrices, params, 20);

    const out = await call(handlers.products, reqBody('GET', null, { limit: '200' }));
    assert.strictEqual(out.status, 200);
    const ids = out.body.products.map((product) => product.id);
    assert.strictEqual(ids.includes('prod_HIDDEN1'), false);
    assert.strictEqual(ids.includes('prod_VISIBLE0'), true);
    assert.strictEqual(ids.includes('prod_VISIBLE1'), true);
  });

  await test('get-product returns real variant price IDs', async () => {
    stripeMock.products.retrieve = async () => products[0];
    stripeMock.prices.list = async (params) => paginate(prices.filter((p) => p.product === params.product), params);
    const out = await call(handlers.product, reqBody('GET', null, { id: 'prod_A1' }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.priceId, 'price_A1');
    assert.deepStrictEqual(out.body.variants.map((v) => v.priceId), ['price_A1', 'price_A2']);
    assert.strictEqual(out.body.available, true);
  });

  await test('get-product 404s an inactive product', async () => {
    stripeMock.products.retrieve = async () => ({ ...products[0], active: false });
    const out = await call(handlers.product, reqBody('GET', null, { id: 'prod_A1' }));
    assert.strictEqual(out.status, 404);
  });

  await test('get-product 404s an explicitly hidden product', async () => {
    stripeMock.products.retrieve = async () => ({
      ...products[0],
      metadata: { category: 'haircare', hidden: 'true' },
    });
    const out = await call(handlers.product, reqBody('GET', null, { id: 'prod_A1' }));
    assert.strictEqual(out.status, 404);
  });

  await test('get-product 400s an invalid id', async () => {
    const out = await call(handlers.product, reqBody('GET', null, { id: '../secret' }));
    assert.strictEqual(out.status, 400);
  });

  await test('get-product reports a product with no usable price as unavailable', async () => {
    stripeMock.products.retrieve = async () => products[2];
    stripeMock.prices.list = async () => ({ data: [], has_more: false });
    const out = await call(handlers.product, reqBody('GET', null, { id: 'prod_C1' }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.available, false);
    assert.strictEqual(out.body.priceId, null);
  });

  const session = (overrides) => ({
    id: 'cs_test_paid1234',
    payment_status: 'paid',
    status: 'complete',
    payment_intent: { status: 'succeeded' },
    customer_details: { name: 'Buyer Example', email: 'buyer@example.com' },
    amount_subtotal: 2500,
    amount_total: 2500,
    currency: 'usd',
    total_details: { amount_discount: 0, amount_tax: 0, amount_shipping: 0 },
    line_items: { data: [{ description: 'Alpha Oil', quantity: 1, amount_total: 2500, currency: 'usd' }] },
    ...overrides,
  });

  // A Checkout Session object as returned by the webhook's session retrieve
  // (with expanded line_items and payment_intent).
  const webhookSession = (overrides) => ({
    id: 'cs_test_1',
    payment_status: 'paid',
    amount_subtotal: 2200,
    amount_total: 1900,
    currency: 'usd',
    created: 1700000000,
    customer: 'cus_test_emailwh1',
    customer_details: {
      name: 'Ada Lovelace',
      email: 'emailwh@example.com',
      phone: '+15550100000',
      address: {
        line1: '1 Example Street',
        city: 'Tel Aviv',
        postal_code: '6100001',
        country: 'IL',
      },
    },
    shipping_details: {
      name: 'Ada Lovelace',
      address: {
        line1: '1 Example Street',
        line2: 'Suite 2',
        city: 'Tel Aviv',
        state: 'Tel Aviv',
        postal_code: '6100001',
        country: 'IL',
      },
    },
    payment_method_types: ['card'],
    total_details: { amount_discount: 500, amount_tax: 200, amount_shipping: 0 },
    line_items: {
      data: [{
        description: 'Alpha Oil',
        quantity: 1,
        amount_total: 1900,
        currency: 'usd',
        price: { id: 'price_A1', product: 'prod_A1', unit_amount: 1900 },
      }],
    },
    payment_intent: {
      id: 'pi_test_emailwh1',
      status: 'succeeded',
      metadata: {},
      payment_method_details: { type: 'card' },
    },
    ...overrides,
  });

  await test('verify-order returns verified only for paid sessions', async () => {
    stripeMock.checkout.sessions.retrieve = async () => session();
    const paid = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_paid1234' }));
    assert.strictEqual(paid.body.verified, true);
    assert.strictEqual(paid.body.payment_status, 'paid');
    assert.strictEqual(paid.body.email, 'buyer@example.com');
    assert.strictEqual(paid.body.amount_total, 2500);

    stripeMock.checkout.sessions.retrieve = async () => session({ payment_status: 'unpaid', status: 'open', payment_intent: { status: 'requires_payment_method' } });
    const unpaid = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_pending1234' }));
    assert.strictEqual(unpaid.body.verified, false);
  });

  await test('verify-order returns receipt fields for paid sessions', async () => {
    const receiptSession = session({
      id: 'cs_test_receiptfields',
      customer_details: { name: 'Receipt Person', email: 'receipt@example.com' },
      amount_subtotal: 2200,
      amount_total: 1900,
      total_details: { amount_discount: 500, amount_tax: 200, amount_shipping: 0 },
      shipping_details: {
        name: 'Receipt Person',
        address: { line1: '123 Main St', city: 'Denver', state: 'CO', postal_code: '80202', country: 'US' },
      },
      created: 1700000000,
    });
    stripeMock.checkout.sessions.retrieve = async () => receiptSession;
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_receiptfields' }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.customer_name, 'Receipt Person');
    assert.strictEqual(out.body.order_date, new Date(1700000000 * 1000).toISOString());
    assert.strictEqual(out.body.amount_subtotal, 2200);
    assert.strictEqual(out.body.discount_amount, 500);
    assert.strictEqual(out.body.tax_amount, 200);
    assert.deepStrictEqual(out.body.address, ['Receipt Person', '123 Main St', 'Denver', 'CO', '80202', 'US']);
  });

  await test('verify-order flags a failed payment intent', async () => {
    stripeMock.checkout.sessions.retrieve = async () => session({
      payment_status: 'unpaid',
      payment_intent: { status: 'requires_payment_method', last_payment_error: { code: 'card_declined' } },
    });
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_failed1234' }));
    assert.strictEqual(out.body.verified, false);
    assert.strictEqual(out.body.payment_failed, true);
  });

  await test('verify-order treats no_payment_required as not verified', async () => {
    stripeMock.checkout.sessions.retrieve = async () => session({ payment_status: 'no_payment_required' });
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_nopay1234' }));
    assert.strictEqual(out.body.verified, false);
    assert.strictEqual(out.body.payment_status, 'no_payment_required');
  });

  await test('verify-order validates the session id', async () => {
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'nonsense' }));
    assert.strictEqual(out.status, 400);
  });

  await test('verify-order maps a missing session to 404', async () => {
    const error = new Error('No such checkout session');
    error.code = 'resource_missing';
    stripeMock.checkout.sessions.retrieve = async () => { throw error; };
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_missing1234' }));
    assert.strictEqual(out.status, 404);
  });

  function streamReq(raw, method = 'POST', signature = 'valid-signature') {
    const req = new PassThrough();
    req.method = method;
    req.headers = signature ? { 'stripe-signature': signature } : {};
    req.query = {};
    req.end(raw);
    return req;
  }

  await test('webhook rejects a missing signature', async () => {
    const out = await call(handlers.webhook, streamReq('{}', 'POST', ''));
    assert.strictEqual(out.status, 400);
  });

  await test('webhook rejects an invalid signature', async () => {
    const out = await call(handlers.webhook, streamReq('{}', 'POST', 'wrong'));
    assert.strictEqual(out.status, 400);
  });

  await test('webhook accepts a signed event', async () => {
    stripeMock.checkout.sessions.retrieve = async () => webhookSession({ id: 'cs_test_1', payment_status: 'paid' });
    const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_1', payment_status: 'paid', amount_total: 2500, currency: 'usd' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.received, true);
  });

  await test('webhook accepts the three supported event types', async () => {
    for (const type of ['payment_intent.payment_failed', 'charge.refunded']) {
      const raw = JSON.stringify({ type, data: { object: { id: 'x', amount: 1, currency: 'usd', amount_refunded: 1, last_payment_error: null } } });
      const out = await call(handlers.webhook, streamReq(raw));
      assert.strictEqual(out.status, 200);
    }
  });

  await test('webhook rejects GET', async () => {
    const out = await call(handlers.webhook, streamReq('', 'GET'));
    assert.strictEqual(out.status, 405);
  });

  // ---- WEBHOOK ORDER CONFIRMATION EMAIL (lib/email.js + api/webhook.js, mocked SMTP) ----

  const smtpFixture = {
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'user@example.test',
    SMTP_PASS: 'test-smtp-password',
    EMAIL_FROM: 'orders@yehonam.com',
    EMAIL_FROM_NAME: 'Yehonam Suds',
  };
  const savedSmtpEnv = {};
  Object.keys(smtpFixture).forEach((key) => { savedSmtpEnv[key] = process.env[key]; process.env[key] = smtpFixture[key]; });

  const emailLib = require(path.join(ROOT, 'lib/email.js'));

  function markerUpdatesFor(paymentIntentId) {
    return stripeMock.paymentIntentUpdates.filter(
      (u) => u.id === paymentIntentId &&
        u.params &&
        u.params.metadata &&
        u.params.metadata.yehonam_order_email_status === 'sent'
    );
  }

  function resetOrderPersistence(result = true, error = null) {
    supabaseState.rpcCalls.length = 0;
    supabaseState.rpcResult = result;
    supabaseState.rpcError = error;
  }

  await test('webhook sends an order confirmation email for a paid Checkout Session', async () => {
    emailMock.sent.length = 0;
    stripeMock.paymentIntentUpdates.length = 0;
    const paidSession = webhookSession({ id: 'cs_test_emailwh1', payment_status: 'paid' });
    stripeMock.checkout.sessions.retrieve = async () => paidSession;
    const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_emailwh1', payment_status: 'paid' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.received, true);
    const mail = emailMock.sent.find((m) => m.to === 'emailwh@example.com');
    assert.ok(mail, 'an email is sent to the customer email from the session');
    assert.ok(String(mail.subject).startsWith('Order confirmed: #'), 'subject starts with "Order confirmed: #"');
    assert.ok(mail.text.includes('Ada Lovelace'), 'text includes the customer name');
    assert.ok(mail.text.includes('YOUR ORDER IS CONFIRMED!'), 'text includes the receipt heading');
    assert.ok(mail.text.includes('Alpha Oil'), 'text includes the purchased product');
    assert.ok(mail.text.includes('Subtotal: $22.00'), 'text includes the subtotal');
    assert.ok(mail.text.includes('Discount: -$5.00'), 'text includes the discount when applicable');
    assert.ok(mail.text.includes('Tax: +$2.00'), 'text includes the tax when charged');
    assert.ok(mail.text.includes('Total paid: $19.00'), 'text includes the total paid');
    assert.strictEqual(markerUpdatesFor(paidSession.payment_intent.id).length, 1, 'the PaymentIntent sent marker is persisted');
  });

  await test('webhook does not send emails for unpaid or no-payment sessions', async () => {
    emailMock.sent.length = 0;
    for (const status of ['unpaid', 'no_payment_required']) {
      const s = webhookSession({ id: `cs_test_emailwh_${status}`, payment_status: status, payment_intent: null });
      stripeMock.checkout.sessions.retrieve = async () => s;
      const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: `cs_test_emailwh_${status}`, payment_status: status } } });
      const out = await call(handlers.webhook, streamReq(raw));
      assert.strictEqual(out.status, 200);
    }
    assert.strictEqual(emailMock.sent.length, 0, 'no email is sent for non-paid sessions');
  });

  await test('webhook sends an order confirmation email on async_payment_succeeded for a paid session', async () => {
    emailMock.sent.length = 0;
    stripeMock.paymentIntentUpdates.length = 0;
    const asyncSession = webhookSession({ id: 'cs_test_emailasync1', payment_status: 'paid' });
    stripeMock.checkout.sessions.retrieve = async () => asyncSession;
    const raw = JSON.stringify({ type: 'checkout.session.async_payment_succeeded', data: { object: { id: 'cs_test_emailasync1', payment_status: 'paid' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    const mail = emailMock.sent.find((m) => m.to === 'emailwh@example.com');
    assert.ok(mail, 'an email is sent on async_payment_succeeded for a paid session');
    assert.ok(String(mail.subject).startsWith('Order confirmed: #'), 'subject starts with "Order confirmed: #"');
    assert.ok(mail.text.includes('Ada Lovelace'), 'text includes the customer name');
    assert.ok(mail.text.includes('Alpha Oil'), 'text includes the purchased product');
    assert.ok(mail.text.includes('Total paid: $19.00'), 'text includes the total paid');
    assert.strictEqual(markerUpdatesFor(asyncSession.payment_intent.id).length, 1, 'the PaymentIntent sent marker is persisted');
  });

  await test('webhook does not send emails for async_payment_succeeded when the session is not paid', async () => {
    emailMock.sent.length = 0;
    const unpaidAsyncSession = webhookSession({ id: 'cs_test_emailasync2', payment_status: 'unpaid', payment_intent: null });
    stripeMock.checkout.sessions.retrieve = async () => unpaidAsyncSession;
    const raw = JSON.stringify({ type: 'checkout.session.async_payment_succeeded', data: { object: { id: 'cs_test_emailasync2', payment_status: 'unpaid' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(emailMock.sent.length, 0, 'no email is sent when the session is not paid');
  });

  await test('webhook acknowledges an already-sent PaymentIntent without resending', async () => {
    emailMock.sent.length = 0;
    const sentSession = webhookSession({
      id: 'cs_test_emailwh_sent',
      payment_intent: { id: 'pi_test_emailwh_sent', status: 'succeeded', metadata: { yehonam_order_email_status: 'sent' } },
    });
    stripeMock.checkout.sessions.retrieve = async () => sentSession;
    const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_emailwh_sent', payment_status: 'paid' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(emailMock.sent.length, 0);
  });

  await test('webhook persists the order before returning retryable non-2xx when SMTP fails', async () => {
    resetOrderPersistence(true);
    emailMock.sent.length = 0;
    stripeMock.paymentIntentUpdates.length = 0;
    emailMock.failNext = true;
    const failSession = webhookSession({
      id: 'cs_test_emailwh_smtp',
      payment_intent: {
        id: 'pi_test_emailwh_smtp',
        status: 'succeeded',
        metadata: {},
        payment_method_details: { type: 'card' },
      },
    });
    stripeMock.checkout.sessions.retrieve = async () => failSession;
    const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_emailwh_smtp', payment_status: 'paid' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 500, 'non-2xx so Stripe retries the webhook');
    assert.strictEqual(supabaseState.rpcCalls.length, 1, 'the order was persisted before the email attempt');
    assert.strictEqual(emailMock.sent.length, 0);
    assert.strictEqual(markerUpdatesFor('pi_test_emailwh_smtp').length, 0, 'no sent marker is persisted on SMTP failure');
    // The payment itself is unchanged — verify-order still reports paid.
    const verified = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_emailwh_smtp' }));
    assert.strictEqual(verified.status, 200);
    assert.strictEqual(verified.body.verified, true);
  });

  // ---- WEBHOOK ORDER PERSISTENCE (service-role RPC mock, no live database) ----

  await test('webhook persists a paid session with Stripe references, totals and address', async () => {
    resetOrderPersistence(true);
    emailMock.sent.length = 0;
    stripeMock.paymentIntentUpdates.length = 0;
    const paidSession = webhookSession({
      id: 'cs_test_persist001',
      payment_intent: {
        id: 'pi_test_persist001',
        status: 'succeeded',
        metadata: {},
        payment_method_details: { type: 'card' },
      },
    });
    stripeMock.checkout.sessions.retrieve = async () => paidSession;
    const raw = JSON.stringify({
      type: 'checkout.session.completed',
      data: { object: { id: paidSession.id, payment_status: 'paid' } },
    });

    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(supabaseState.rpcCalls.length, 1, 'one atomic persistence call');
    const rpc = supabaseState.rpcCalls[0];
    assert.strictEqual(rpc.name, 'record_verified_order');

    const { p_order: order, p_lines: lines } = rpc.params;
    assert.strictEqual(order.id, 'cs_test_persist001');
    assert.strictEqual(order.payment_status, 'Paid');
    assert.strictEqual(order.fulfilment_status, 'Processing');
    assert.strictEqual(order.customer_name, 'Ada Lovelace');
    assert.strictEqual(order.customer_email, 'emailwh@example.com');
    assert.strictEqual(order.customer_phone, '+15550100000');
    assert.ok(order.customer_address.includes('1 Example Street'));
    assert.strictEqual(order.shipping_city, 'Tel Aviv');
    assert.strictEqual(order.shipping_postal_code, '6100001');
    assert.strictEqual(order.currency, 'usd');
    assert.strictEqual(order.amount_total, 1900);
    assert.strictEqual(order.amount_subtotal, 2200);
    assert.strictEqual(order.amount_discount, 500);
    assert.strictEqual(order.amount_tax, 200);
    assert.strictEqual(order.payment_intent_id, 'pi_test_persist001');
    assert.strictEqual(order.payment_intent_status, 'succeeded');
    assert.strictEqual(order.payment_method_type, 'card');
    assert.strictEqual(order.stripe_customer_id, 'cus_test_emailwh1');
    assert.strictEqual(order.stripe_payment_status, 'paid');
    assert.strictEqual(order.placed_at, new Date(1700000000 * 1000).toISOString());

    assert.strictEqual(lines.length, 1);
    assert.strictEqual(lines[0].product_id, 'prod_A1');
    assert.strictEqual(lines[0].stripe_price_id, 'price_A1');
    assert.strictEqual(lines[0].name, 'Alpha Oil');
    assert.strictEqual(lines[0].quantity, 1);
    assert.strictEqual(lines[0].unit_price, 1900);
    assert.strictEqual(lines[0].amount_total, 1900);
    assert.strictEqual(lines[0].currency, 'usd');
  });

  await test('duplicate webhook delivery keeps the same order id and creates no extra lines', async () => {
    resetOrderPersistence(true);
    emailMock.sent.length = 0;
    stripeMock.paymentIntentUpdates.length = 0;
    const duplicateSession = webhookSession({
      id: 'cs_test_persist_duplicate',
      payment_intent: {
        id: 'pi_test_persist_duplicate',
        status: 'succeeded',
        metadata: {},
        payment_method_details: { type: 'card' },
      },
    });
    stripeMock.checkout.sessions.retrieve = async () => duplicateSession;
    const raw = JSON.stringify({
      type: 'checkout.session.completed',
      data: { object: { id: duplicateSession.id, payment_status: 'paid' } },
    });

    const first = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(first.status, 200);
    assert.strictEqual(supabaseState.rpcCalls.length, 1);

    // The database function returns false on conflict; no second insert occurs.
    supabaseState.rpcResult = false;
    const second = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(second.status, 200);
    assert.strictEqual(supabaseState.rpcCalls.length, 2, 'a second delivery still calls the idempotent RPC');
    assert.deepStrictEqual(
      supabaseState.rpcCalls.map((entry) => entry.params.p_order.id),
      ['cs_test_persist_duplicate', 'cs_test_persist_duplicate'],
      'both deliveries use the same unique session id'
    );
    assert.strictEqual(emailMock.sent.length, 1, 'only one confirmation email is sent');
    assert.strictEqual(markerUpdatesFor('pi_test_persist_duplicate').length, 1);
  });

  await test('webhook returns a retryable non-2xx on database failure without sending email', async () => {
    emailMock.sent.length = 0;
    stripeMock.paymentIntentUpdates.length = 0;
    resetOrderPersistence(null, new Error('database temporarily unavailable'));
    const failedSession = webhookSession({
      id: 'cs_test_persist_db_fail',
      payment_intent: {
        id: 'pi_test_persist_db_fail',
        status: 'succeeded',
        metadata: {},
        payment_method_details: { type: 'card' },
      },
    });
    stripeMock.checkout.sessions.retrieve = async () => failedSession;

    try {
      const raw = JSON.stringify({
        type: 'checkout.session.completed',
        data: { object: { id: failedSession.id, payment_status: 'paid' } },
      });
      const out = await call(handlers.webhook, streamReq(raw));
      assert.strictEqual(out.status, 500, 'non-2xx so Stripe retries the failed write');
      assert.strictEqual(supabaseState.rpcCalls.length, 1);
      assert.strictEqual(emailMock.sent.length, 0, 'email is not sent before persistence succeeds');
      assert.strictEqual(markerUpdatesFor('pi_test_persist_db_fail').length, 0);

      const verified = await call(handlers.verify, reqBody('GET', null, { session_id: failedSession.id }));
      assert.strictEqual(verified.status, 200);
      assert.strictEqual(verified.body.verified, true, 'payment behaviour is unchanged');
    } finally {
      supabaseState.rpcError = null;
      supabaseState.rpcResult = true;
    }
  });

  await test('sendOrderConfirmationEmail dedupes on PaymentIntent metadata', async () => {
    emailMock.sent.length = 0;
    stripeMock.paymentIntentUpdates.length = 0;
    const dedupeSession = {
      ...session(),
      id: 'cs_test_emaildedupe1234',
      payment_intent: { id: 'pi_test_emaildedupe', status: 'succeeded', metadata: {} },
    };
    const first = await emailLib.sendOrderConfirmationEmail(dedupeSession, stripeMock);
    const second = await emailLib.sendOrderConfirmationEmail(dedupeSession, stripeMock);
    assert.strictEqual(first.sent, true);
    assert.strictEqual(second.sent, false);
    assert.strictEqual(second.reason, 'already-sent');
    assert.strictEqual(emailMock.sent.length, 1, 'only one email is recorded');
    assert.strictEqual(markerUpdatesFor('pi_test_emaildedupe').length, 1, 'sent marker is persisted on the PaymentIntent');
  });

  await test('sendOrderConfirmationEmail in-flight guard prevents concurrent duplicates', async () => {
    emailMock.sent.length = 0;
    let releaseSend;
    const gate = new Promise((resolve) => { releaseSend = resolve; });
    const originalCreateTransport = emailMock.createTransport;
    emailMock.createTransport = () => ({
      sendMail: async (mail) => {
        await gate;
        emailMock.sent.push({ ...mail });
        return { accepted: ['buyer@example.com'], response: '250 OK' };
      },
    });
    const inflightSession = {
      ...session(),
      id: 'cs_test_emailinflight1',
      payment_intent: { id: 'pi_test_emailinflight', status: 'succeeded', metadata: {} },
    };
    try {
      const first = emailLib.sendOrderConfirmationEmail(inflightSession, stripeMock);
      const second = await emailLib.sendOrderConfirmationEmail(inflightSession, stripeMock);
      assert.strictEqual(second.sent, false);
      assert.strictEqual(second.reason, 'in-flight');
      releaseSend();
      const firstResult = await first;
      assert.strictEqual(firstResult.sent, true);
      assert.strictEqual(emailMock.sent.length, 1);
    } finally {
      emailMock.createTransport = originalCreateTransport;
      releaseSend();
    }
  });

  await test('sendOrderConfirmationEmail is a no-op when SMTP is not configured', async () => {
    const saved = {};
    ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM'].forEach((key) => { saved[key] = process.env[key]; delete process.env[key]; });
    try {
      const result = await emailLib.sendOrderConfirmationEmail(
        session({ id: 'cs_test_emailnoconf1234', customer_details: { email: 'emailnoconf@example.com' } }),
        stripeMock
      );
      assert.strictEqual(result.sent, false);
      assert.strictEqual(result.reason, 'not-configured');
    } finally {
      ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM'].forEach((key) => {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      });
    }
  });

  await test('verify-order never sends order confirmation emails (sending moved to the webhook)', async () => {
    emailMock.sent.length = 0;
    stripeMock.checkout.sessions.retrieve = async () =>
      session({ id: 'cs_test_emailverify1', customer_details: { email: 'emailverify@example.com' } });
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_emailverify1' }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.verified, true);
    assert.strictEqual(emailMock.sent.length, 0);
  });

  await test('verify-order still reports paid when SMTP is unavailable', async () => {
    emailMock.failNext = true;
    stripeMock.checkout.sessions.retrieve = async () =>
      session({ id: 'cs_test_emailverifyfail1', customer_details: { email: 'emailverifyfail@example.com' } });
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_emailverifyfail1' }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.verified, true);
  });


  // ---- STOCK, KEY GUARD, LINE ITEMS, REFUNDS (added in the audit) ----

  // The previous test leaves a pending SMTP failure that nothing consumes.
  emailMock.failNext = false;

  const resetStock = () => {
    supabaseState.stock = new Map();
    supabaseState.stockError = null;
    supabaseState.stockQueries.length = 0;
  };
  const checkoutPrice = (id) => ({ ...priceForCheckout(id), product: { id: 'prod_A1', name: 'Alpha Oil', active: true, deleted: false } });
  const checkoutBody = (items) => reqBody('POST', { items });

  await test('create-checkout rejects a sold-out product with 409 and creates no session', async () => {
    resetStock();
    supabaseState.stock.set('prod_A1', { stock: 0, low_stock_threshold: 2 });
    stripeMock.capturedSession = null;
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    const out = await call(handlers.checkout, checkoutBody([{ priceId: 'price_A1', quantity: 1 }]));
    assert.strictEqual(out.status, 409);
    assert.ok(/sold out/i.test(out.body.error), out.body.error);
    assert.ok(out.body.error.includes('Alpha Oil'));
    assert.deepStrictEqual(out.body.unavailable, [{ productId: 'prod_A1', name: 'Alpha Oil', available: 0 }]);
    assert.strictEqual(stripeMock.capturedSession, null, 'no Stripe session may be created');
  });

  await test('create-checkout sums quantities across prices of one product before comparing stock', async () => {
    resetStock();
    supabaseState.stock.set('prod_A1', { stock: 3, low_stock_threshold: 2 });
    stripeMock.capturedSession = null;
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    const out = await call(handlers.checkout, checkoutBody([
      { priceId: 'price_A1', quantity: 2 }, { priceId: 'price_A2', quantity: 2 },
    ]));
    assert.strictEqual(out.status, 409);
    assert.ok(/Only 3 of "Alpha Oil" left/.test(out.body.error), out.body.error);
    assert.strictEqual(stripeMock.capturedSession, null);
  });

  await test('create-checkout allows a purchase that stock covers, and sends only price and quantity to Stripe', async () => {
    resetStock();
    supabaseState.stock.set('prod_A1', { stock: 4, low_stock_threshold: 2 });
    stripeMock.capturedSession = null;
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    const out = await call(handlers.checkout, checkoutBody([
      { priceId: 'price_A1', quantity: 2 }, { priceId: 'price_A2', quantity: 2 },
    ]));
    assert.strictEqual(out.status, 200);
    assert.deepStrictEqual(stripeMock.capturedSession.line_items, [
      { price: 'price_A1', quantity: 2 }, { price: 'price_A2', quantity: 2 },
    ]);
    assert.deepStrictEqual(supabaseState.stockQueries[0].ids, ['prod_A1']);
  });

  await test('create-checkout treats products with no stock record as untracked', async () => {
    resetStock();
    stripeMock.capturedSession = null;
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    const out = await call(handlers.checkout, checkoutBody([{ priceId: 'price_A1', quantity: 5 }]));
    assert.strictEqual(out.status, 200);
  });

  await test('create-checkout fails closed (503, no session) when stock cannot be read', async () => {
    resetStock();
    supabaseState.stockError = { code: 'XX000', message: 'db down' };
    stripeMock.capturedSession = null;
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    const out = await call(handlers.checkout, checkoutBody([{ priceId: 'price_A1', quantity: 1 }]));
    assert.strictEqual(out.status, 503);
    assert.strictEqual(stripeMock.capturedSession, null);
    resetStock();
  });

  await test('create-checkout still works when Supabase is not configured (stock check skipped, logged)', async () => {
    resetStock();
    stripeMock.capturedSession = null;
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    const out = await withEnv({ SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined }, () =>
      call(handlers.checkout, checkoutBody([{ priceId: 'price_A1', quantity: 1 }])));
    assert.strictEqual(out.status, 200);
  });

  await test('get-products reports stock status without exposing counts', async () => {
    resetStock();
    supabaseState.stock.set('prod_A1', { stock: 0, low_stock_threshold: 2 });
    supabaseState.stock.set('prod_B1', { stock: 2, low_stock_threshold: 5 });
    stripeMock.products.list = async (params) => paginate(products, params);
    stripeMock.prices.list = async (params) => paginate(prices, params);
    const out = await call(handlers.products, reqBody('GET', null, {}));
    assert.strictEqual(out.status, 200);
    const alpha = out.body.products.find((p) => p.id === 'prod_A1');
    const beta = out.body.products.find((p) => p.id === 'prod_B1');
    assert.strictEqual(alpha.inStock, false);
    assert.strictEqual(beta.inStock, true);
    assert.strictEqual(beta.lowStock, true);
    assert.strictEqual(JSON.stringify(out.body).includes('"stock"'), false, 'exact stock must not be public');
    resetStock();
  });

  await test('get-products still loads when the stock lookup fails (products show as available)', async () => {
    resetStock();
    supabaseState.stockError = { code: 'XX000', message: 'db down' };
    stripeMock.products.list = async (params) => paginate(products, params);
    stripeMock.prices.list = async (params) => paginate(prices, params);
    const out = await call(handlers.products, reqBody('GET', null, {}));
    assert.strictEqual(out.status, 200);
    assert.ok(out.body.products.every((p) => p.inStock === true));
    resetStock();
  });

  await test('get-product reports a sold-out product', async () => {
    resetStock();
    supabaseState.stock.set('prod_A1', { stock: 0, low_stock_threshold: 2 });
    stripeMock.products.retrieve = async () => products[0];
    stripeMock.prices.list = async (params) => paginate(prices.filter((p) => p.product === params.product), params);
    const out = await call(handlers.product, reqBody('GET', null, { id: 'prod_A1' }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.inStock, false);
    resetStock();
  });

  await test('catalogue diagnostics are silent by default', async () => {
    const logged = [];
    const original = console.log;
    console.log = (...args) => { logged.push(args.join(' ')); };
    try {
      stripeMock.products.list = async (params) => paginate(products, params);
      stripeMock.prices.list = async (params) => paginate(prices, params);
      await call(handlers.products, reqBody('GET', null, {}));
    } finally {
      console.log = original;
    }
    assert.strictEqual(logged.filter((line) => line.includes('[catalogue-diag]')).length, 0);
  });

  await test('a live Stripe key is refused in Preview, development and local environments', async () => {
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    resetStock();
    for (const env of [
      { VERCEL_ENV: 'preview', VERCEL_URL: 'yehonam-abc.vercel.app', STRIPE_SECRET_KEY: 'sk_live_FAKEKEY' },
      { VERCEL_ENV: 'preview', VERCEL_URL: 'yehonam-abc.vercel.app', STRIPE_SECRET_KEY: 'rk_live_FAKEKEY' },
      { VERCEL_ENV: 'development', STRIPE_SECRET_KEY: 'sk_live_FAKEKEY' },
      { VERCEL_ENV: undefined, STRIPE_SECRET_KEY: 'sk_live_FAKEKEY' },
    ]) {
      stripeMock.capturedSession = null;
      const out = await withEnv(env, () => call(handlers.checkout, checkoutBody([{ priceId: 'price_A1', quantity: 1 }])));
      assert.strictEqual(out.status, 503, JSON.stringify(env));
      assert.strictEqual(stripeMock.capturedSession, null);
    }
    const verify = await withEnv({ VERCEL_ENV: 'preview', STRIPE_SECRET_KEY: 'sk_live_FAKEKEY' }, () =>
      call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_guard1' })));
    assert.strictEqual(verify.status, 503);
    const catalogue = await withEnv({ VERCEL_ENV: 'preview', STRIPE_SECRET_KEY: 'sk_live_FAKEKEY' }, () =>
      call(handlers.products, reqBody('GET', null, {})));
    assert.strictEqual(catalogue.status, 503);
  });

  await test('Production accepts a live key, and a test key with a warning (not a failure)', async () => {
    stripeMock.prices.retrieve = async (id) => checkoutPrice(id);
    resetStock();
    for (const key of ['sk_live_FAKEKEY', 'sk_test_FAKEKEY']) {
      stripeMock.capturedSession = null;
      const out = await withEnv({ VERCEL_ENV: 'production', STRIPE_SECRET_KEY: key }, () =>
        call(handlers.checkout, checkoutBody([{ priceId: 'price_A1', quantity: 1 }])));
      assert.strictEqual(out.status, 200, key);
    }
  });

  await test('webhook loads every line item when Stripe returns only the first 10', async () => {
    resetStock();
    supabaseState.rpcCalls.length = 0;
    const mkItem = (n) => ({
      id: `li_${n}`, description: `Item ${n}`, quantity: 1, amount_total: 1000, currency: 'usd',
      price: { id: `price_L${n}`, product: `prod_L${n}`, unit_amount: 1000 },
    });
    const all = Array.from({ length: 12 }, (_, i) => mkItem(i + 1));
    const base = webhookSession({ id: 'cs_test_manylines', payment_status: 'paid' });
    stripeMock.checkout.sessions.retrieve = async () => ({ ...base, line_items: { data: all.slice(0, 10), has_more: true } });
    stripeMock.checkout.sessions.listLineItems = (id) => {
      assert.strictEqual(id, 'cs_test_manylines');
      return (async function* () { for (const item of all) yield item; })();
    };
    const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_manylines', payment_status: 'paid' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    const rpc = supabaseState.rpcCalls.find((c) => c.name === 'record_verified_order');
    assert.strictEqual(rpc.params.p_lines.length, 12, 'all 12 lines are persisted');
    delete stripeMock.checkout.sessions.listLineItems;
  });

  await test('webhook does not fetch extra line items when none are missing', async () => {
    let listed = false;
    stripeMock.checkout.sessions.retrieve = async () => webhookSession({ id: 'cs_test_fewlines', payment_status: 'paid' });
    stripeMock.checkout.sessions.listLineItems = () => { listed = true; return []; };
    const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_fewlines', payment_status: 'paid' } } });
    const out = await call(handlers.webhook, streamReq(raw));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(listed, false);
    delete stripeMock.checkout.sessions.listLineItems;
  });

  const refundEvent = (charge) => JSON.stringify({ type: 'charge.refunded', data: { object: charge } });

  await test('webhook marks the order Refunded on a full refund', async () => {
    supabaseState.rpcCalls.length = 0;
    const out = await call(handlers.webhook, streamReq(refundEvent({
      id: 'ch_full', refunded: true, payment_intent: 'pi_full', amount_refunded: 2500, currency: 'usd',
    })));
    assert.strictEqual(out.status, 200);
    const rpc = supabaseState.rpcCalls.find((c) => c.name === 'mark_order_refunded');
    assert.ok(rpc, 'mark_order_refunded was called');
    assert.deepStrictEqual(rpc.params, { p_payment_intent_id: 'pi_full' });
  });

  await test('webhook accepts an expanded payment_intent object on a full refund', async () => {
    supabaseState.rpcCalls.length = 0;
    await call(handlers.webhook, streamReq(refundEvent({
      id: 'ch_full2', refunded: true, payment_intent: { id: 'pi_full2' }, amount_refunded: 1, currency: 'usd',
    })));
    assert.deepStrictEqual(supabaseState.rpcCalls.find((c) => c.name === 'mark_order_refunded').params, { p_payment_intent_id: 'pi_full2' });
  });

  await test('webhook leaves the order alone on a partial refund', async () => {
    supabaseState.rpcCalls.length = 0;
    const out = await call(handlers.webhook, streamReq(refundEvent({
      id: 'ch_part', refunded: false, payment_intent: 'pi_part', amount_refunded: 500, currency: 'usd',
    })));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(supabaseState.rpcCalls.some((c) => c.name === 'mark_order_refunded'), false);
  });

  await test('webhook returns a retryable 500 when marking a refund fails in the database', async () => {
    supabaseState.rpcError = new Error('db unavailable');
    const out = await call(handlers.webhook, streamReq(refundEvent({
      id: 'ch_err', refunded: true, payment_intent: 'pi_err', amount_refunded: 1, currency: 'usd',
    })));
    supabaseState.rpcError = null;
    assert.strictEqual(out.status, 500);
  });

  await test('webhook acknowledges a refund for a charge with no payment intent', async () => {
    supabaseState.rpcCalls.length = 0;
    const out = await call(handlers.webhook, streamReq(refundEvent({ id: 'ch_nopi', refunded: true, payment_intent: null, amount_refunded: 1, currency: 'usd' })));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(supabaseState.rpcCalls.length, 0);
  });

  await test('verify-order lists every line item, not just the first 10', async () => {
    const mkItem = (n) => ({ id: `li_${n}`, description: `Item ${n}`, quantity: 1, amount_total: 1000, currency: 'usd', price: { id: `price_V${n}`, product: `prod_V${n}` } });
    const all = Array.from({ length: 13 }, (_, i) => mkItem(i + 1));
    const base = webhookSession({ id: 'cs_test_verifymany', payment_status: 'paid' });
    stripeMock.checkout.sessions.retrieve = async () => ({ ...base, status: 'complete', line_items: { data: all.slice(0, 10), has_more: true } });
    stripeMock.checkout.sessions.listLineItems = () => (async function* () { for (const item of all) yield item; })();
    const out = await call(handlers.verify, reqBody('GET', null, { session_id: 'cs_test_verifymany' }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.line_items.length, 13);
    delete stripeMock.checkout.sessions.listLineItems;
  });

  Object.keys(smtpFixture).forEach((key) => {
    if (savedSmtpEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedSmtpEnv[key];
  });

  console.log(results.join('\n'));
  const failed = results.filter((line) => line.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
