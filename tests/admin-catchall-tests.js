const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const adminApi = require(path.join(ROOT, 'api/admin.js'));

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function call(handler, req) {
  const res = makeRes();
  await handler(req, res);
  return res;
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message}`);
  }
}

async function main() {
  await test('dispatcher routes /api/admin/session to the session handler', async () => {
    const original = adminApi.ROUTES.get('session');
    let called = false;
    adminApi.ROUTES.set('session', async (req, res) => {
      called = true;
      res.status(200).json({ ok: true, query: req.query });
    });
    try {
      const out = await call(adminApi, {
        method: 'GET',
        url: '/api/admin/session',
        query: { __admin_path: 'session' },
        headers: {},
      });
      assert.equal(called, true);
      assert.equal(out.statusCode, 200);
      assert.deepEqual(out.body, { ok: true, query: { __admin_path: 'session' } });
    } finally {
      adminApi.ROUTES.set('session', original);
    }
  });

  await test('dispatcher routes nested /api/admin/invitations/accept', async () => {
    const original = adminApi.ROUTES.get('invitations/accept');
    let called = false;
    adminApi.ROUTES.set('invitations/accept', async (req, res) => {
      called = true;
      res.status(200).json({ ok: 'accept' });
    });
    try {
      const out = await call(adminApi, {
        method: 'POST',
        url: '/api/admin/invitations/accept',
        query: { __admin_path: 'invitations/accept' },
        headers: {},
      });
      assert.equal(called, true);
      assert.equal(out.statusCode, 200);
      assert.deepEqual(out.body, { ok: 'accept' });
    } finally {
      adminApi.ROUTES.set('invitations/accept', original);
    }
  });

  await test('dispatcher preserves query params for inventory-movements', async () => {
    const original = adminApi.ROUTES.get('inventory-movements');
    let seen;
    adminApi.ROUTES.set('inventory-movements', async (req, res) => {
      seen = { ...req.query };
      res.status(200).json({ ok: true });
    });
    try {
      const out = await call(adminApi, {
        method: 'GET',
        url: '/api/admin/inventory-movements?productId=preview-test',
        query: { __admin_path: 'inventory-movements', productId: 'preview-test' },
        headers: {},
      });
      assert.equal(out.statusCode, 200);
      assert.equal(seen.productId, 'preview-test');
      assert.equal(seen.__admin_path, 'inventory-movements');
    } finally {
      adminApi.ROUTES.set('inventory-movements', original);
    }
  });

  await test('dispatcher returns controlled JSON 404 for unknown admin routes', async () => {
    const out = await call(adminApi, {
      method: 'GET',
      url: '/api/admin/preview-unknown-route',
      query: { __admin_path: 'preview-unknown-route' },
      headers: {},
    });
    assert.equal(out.statusCode, 404);
    assert.deepEqual(out.body, { error: 'Admin endpoint not found.' });
  });

  await test('dispatcher returns 405 and Allow for unsupported HTTP methods via real handler', async () => {
    const out = await call(adminApi, {
      method: 'POST',
      url: '/api/admin/session',
      query: { __admin_path: 'session' },
      headers: { origin: 'https://yehonam.com' },
      body: {},
    });
    assert.equal(out.statusCode, 405);
    assert.match(String(out.headers.allow || ''), /GET/);
  });

  await test('dispatcher normalizes trailing slashes in rewrite path param', async () => {
    const original = adminApi.ROUTES.get('session');
    let called = false;
    adminApi.ROUTES.set('session', async (req, res) => { called = true; res.status(200).json({ ok: true }); });
    try {
      const out = await call(adminApi, {
        method: 'GET',
        url: '/api/admin/session/',
        query: { __admin_path: 'session/' },
        headers: {},
      });
      assert.equal(called, true);
      assert.equal(out.statusCode, 200);
    } finally {
      adminApi.ROUTES.set('session', original);
    }
  });

  await test('dispatcher preserves original route path after rewrite via x-vercel-original-path', async () => {
    const original = adminApi.ROUTES.get('session');
    let called = false;
    adminApi.ROUTES.set('session', async (req, res) => { called = true; res.status(200).json({ ok: true }); });
    try {
      const out = await call(adminApi, {
        method: 'GET',
        url: '/api/admin?__admin_path=session',
        query: {},
        headers: { 'x-vercel-original-path': '/api/admin/session' },
      });
      assert.equal(called, true);
      assert.equal(out.statusCode, 200);
    } finally {
      adminApi.ROUTES.set('session', original);
    }
  });

  await test('dispatcher preserves original route path and query params via req.url fallback', async () => {
    const original = adminApi.ROUTES.get('inventory-movements');
    let seen;
    adminApi.ROUTES.set('inventory-movements', async (req, res) => { seen = req.query; res.status(200).json({ ok: true }); });
    try {
      const out = await call(adminApi, {
        method: 'GET',
        url: '/api/admin/inventory-movements?productId=preview-test',
        query: { productId: 'preview-test' },
        headers: {},
      });
      assert.equal(out.statusCode, 200);
      assert.equal(seen.productId, 'preview-test');
    } finally {
      adminApi.ROUTES.set('inventory-movements', original);
    }
  });

  await test('dispatcher returns controlled JSON 404 for /api/admin with no route segment', async () => {
    const out = await call(adminApi, {
      method: 'GET',
      url: '/api/admin',
      query: {},
      headers: {},
    });
    assert.equal(out.statusCode, 404);
    assert.deepEqual(out.body, { error: 'Admin endpoint not found.' });
  });

  await test('vercel rewrite preserves admin SPA routes and adds api admin rewrite', () => {
    const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    const rewrites = config.rewrites || [];
    assert.ok(rewrites.some((r) => r.source === '/api/admin/:path*' && r.destination === '/api/admin?__admin_path=:path*'));
    assert.ok(rewrites.some((r) => r.source === '/admin' && r.destination === '/admin/dist/index.html'));
    assert.ok(rewrites.some((r) => r.source === '/admin/(.*)' && r.destination === '/admin/dist/index.html'));
    const apiRewriteIndex = rewrites.findIndex((r) => r.source === '/api/admin/:path*');
    const adminSpaIndex = rewrites.findIndex((r) => r.source === '/admin/(.*)');
    assert.ok(apiRewriteIndex >= 0 && adminSpaIndex >= 0);
  });

  console.log(results.join('\n'));
  const failed = results.filter((line) => line.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
