const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

// Clearly non-production identifiers used only by this mocked test harness.
const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const INVITEE_ID = '33333333-3333-4333-8333-333333333333';
const REVOKED_ID = '44444444-4444-4444-8444-444444444444';
const OUTSIDER_ID = '55555555-5555-4555-8555-555555555555';
const REINVITE_ID = '66666666-6666-4666-8666-666666666666';

const OWNER_EMAIL = 'owner.placeholder@example.test';
const ADMIN_EMAIL = 'admin.placeholder@example.test';
const INVITEE_EMAIL = 'invitee.placeholder@example.test';
const REVOKED_EMAIL = 'revoked.placeholder@example.test';
const OUTSIDER_EMAIL = 'outsider.placeholder@example.test';
const NEW_EMAIL = 'new.admin.placeholder@example.test';
const REINVITE_EMAIL = 'reinvite.placeholder@example.test';
const SITE_ORIGIN = 'https://shop.example.test';
const NOW = new Date('2026-01-01T00:00:00.000Z');

const state = {};

function resetState() {
  state.profiles = [
    { user_id: OWNER_ID, username: 'owner', active: true, role: 'owner', created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
    { user_id: ADMIN_ID, username: 'administrator', active: true, role: 'admin', created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
    { user_id: REVOKED_ID, username: 'revoked', active: false, role: 'admin', created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
  ];
  state.invitations = [];
  state.transfers = [];
  state.authUsers = new Map([
    [OWNER_ID, { id: OWNER_ID, email: OWNER_EMAIL, email_confirmed_at: NOW.toISOString() }],
    [ADMIN_ID, { id: ADMIN_ID, email: ADMIN_EMAIL, email_confirmed_at: NOW.toISOString() }],
    [INVITEE_ID, { id: INVITEE_ID, email: INVITEE_EMAIL, email_confirmed_at: NOW.toISOString() }],
    [REVOKED_ID, { id: REVOKED_ID, email: REVOKED_EMAIL, email_confirmed_at: NOW.toISOString() }],
    [OUTSIDER_ID, { id: OUTSIDER_ID, email: OUTSIDER_EMAIL, email_confirmed_at: NOW.toISOString() }],
    [REINVITE_ID, { id: REINVITE_ID, email: REINVITE_EMAIL, email_confirmed_at: NOW.toISOString() }],
  ]);
  state.authTokens = new Map([
    ['owner-token', OWNER_ID],
    ['admin-token', ADMIN_ID],
    ['invitee-token', INVITEE_ID],
    ['revoked-token', REVOKED_ID],
    ['outsider-token', OUTSIDER_ID],
    ['reinvite-token', REINVITE_ID],
  ]);
  state.authInvites = [];
  state.otpLinks = [];
  state.rpcCalls = [];
  state.rpcErrors = new Map();
}

function rowsFor(table) {
  if (table === 'admin_profiles') return state.profiles;
  if (table === 'admin_invitations') return state.invitations;
  if (table === 'admin_ownership_transfers') return state.transfers;
  return [];
}

function matches(row, filters) {
  return Object.entries(filters).every(([column, value]) => {
    if (Array.isArray(value)) return value.includes(row[column]);
    return row[column] === value;
  });
}

function makeQuery(table, operation = 'select', payload = null, filters = {}) {
  const response = async (mode) => {
    let data;
    let error = null;

    if (operation === 'insert') {
      const row = {
        id: crypto.randomUUID(),
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        ...payload,
      };
      if (table === 'admin_invitations' && row.status === 'pending') {
        const duplicate = state.invitations.some(
          (item) => item.email === row.email && item.status === 'pending',
        );
        if (duplicate) error = { code: '23505', message: 'duplicate pending invitation' };
      }
      if (!error) rowsFor(table).push(row);
      data = error ? null : [row];
    } else if (operation === 'update') {
      const matched = rowsFor(table).filter((row) => matches(row, filters));
      for (const row of matched) {
        Object.assign(row, payload, { updated_at: NOW.toISOString() });
      }
      data = matched;
    } else if (operation === 'delete') {
      const matched = rowsFor(table).filter((row) => matches(row, filters));
      for (const row of matched) {
        const index = rowsFor(table).indexOf(row);
        rowsFor(table).splice(index, 1);
      }
      data = matched;
    } else {
      data = rowsFor(table).filter((row) => matches(row, filters));
    }

    if (mode === 'single' || mode === 'maybeSingle') {
      return { data: data && data[0] ? data[0] : null, error };
    }
    return { data: data || [], error };
  };

  const query = {
    select() { return query; },
    insert(value) { return makeQuery(table, 'insert', value, filters); },
    update(value) { return makeQuery(table, 'update', value, filters); },
    delete() { return makeQuery(table, 'delete', null, filters); },
    upsert(value) { return makeQuery(table, 'upsert', value, filters); },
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

function rpcError(name) {
  const error = state.rpcErrors.get(name);
  return error || null;
}

const supabaseMock = {
  auth: {
    getUser: async (token) => {
      const userId = state.authTokens.get(token);
      if (!userId || !state.authUsers.has(userId)) {
        return { data: null, error: new Error('Invalid token') };
      }
      return { data: { user: { ...state.authUsers.get(userId) } }, error: null };
    },
    signInWithOtp: async (input) => {
      state.otpLinks.push({ email: input.email, options: input.options });
      return { data: {}, error: null };
    },
    admin: {
      listUsers: async ({ page, perPage }) => {
        if (page !== 1) return { data: { users: [] }, error: null };
        return { data: { users: [...state.authUsers.values()], perPage }, error: null };
      },
      getUserById: async (userId) => {
        const user = state.authUsers.get(userId);
        return { data: { user: user ? { ...user } : null }, error: user ? null : new Error('Not found') };
      },
      inviteUserByEmail: async (email, options) => {
        state.authInvites.push({ email, options });
        const id = crypto.randomUUID();
        state.authUsers.set(id, { id, email, email_confirmed_at: null });
        return { data: { user: { id, email } }, error: null };
      },
    },
  },
  from: (table) => makeQuery(table),
  rpc: async (name, params) => {
    state.rpcCalls.push({ name, params });
    const error = rpcError(name);
    if (error) return { data: null, error };

    if (name === 'accept_admin_invitation') {
      const invitation = state.invitations.find((item) => item.id === params.p_invitation_id);
      if (!invitation) return { data: null, error: { code: 'P0002', message: 'Invitation not found' } };
      if (invitation.token_hash !== params.p_token_hash
        || invitation.email !== params.p_email
        || invitation.status !== 'pending') {
        return { data: null, error: { code: '42501', message: 'Invitation is unavailable' } };
      }
      if (state.profiles.some((row) => row.user_id === params.p_user_id && row.active === true)) {
        return { data: null, error: { code: '23505', message: 'Administrator already active' } };
      }

      const existing = state.profiles.find((row) => row.user_id === params.p_user_id);
      if (existing) {
        Object.assign(existing, {
          username: params.p_username,
          role: 'admin',
          active: true,
          revoked_at: null,
        });
      } else {
        state.profiles.push({
          user_id: params.p_user_id,
          username: params.p_username,
          role: 'admin',
          active: true,
          created_by: invitation.invited_by,
        });
      }
      Object.assign(invitation, {
        status: 'accepted',
        accepted_by: params.p_user_id,
        accepted_at: NOW.toISOString(),
      });
      return { data: [{ user_id: params.p_user_id, username: params.p_username, role: 'admin' }], error: null };
    }

    if (name === 'revoke_admin_membership') {
      const target = state.profiles.find((row) => row.user_id === params.p_user_id);
      if (!target) return { data: null, error: { code: 'P0002', message: 'Administrator not found' } };
      if (target.role === 'owner') {
        return { data: null, error: { code: '42501', message: 'Transfer ownership first' } };
      }
      Object.assign(target, { active: false, role: 'admin', revoked_at: NOW.toISOString() });
      if (params.p_email) {
        for (const invitation of state.invitations) {
          if (invitation.email === params.p_email && invitation.status === 'pending') {
            Object.assign(invitation, { status: 'revoked', revoked_by: params.p_actor_id, revoked_at: NOW.toISOString() });
          }
        }
      }
      return { data: [{ user_id: params.p_user_id, active: false }], error: null };
    }

    if (name === 'transfer_admin_ownership') {
      const from = state.profiles.find((row) => row.user_id === params.p_from_user_id);
      const to = state.profiles.find((row) => row.user_id === params.p_to_user_id);
      if (!from || !to || from.role !== 'owner' || to.role !== 'admin' || !to.active) {
        return { data: null, error: { code: '42501', message: 'Invalid transfer' } };
      }
      Object.assign(from, {
        role: 'admin',
        active: params.p_keep_previous_owner === true,
        revoked_at: params.p_keep_previous_owner === true ? null : NOW.toISOString(),
      });
      Object.assign(to, { role: 'owner', active: true, revoked_at: null });
      state.transfers.push({
        id: crypto.randomUUID(),
        from_user_id: params.p_from_user_id,
        to_user_id: params.p_to_user_id,
        from_email: params.p_from_email,
        to_email: params.p_to_email,
        keep_previous_owner: params.p_keep_previous_owner === true,
        note: params.p_note || '',
        created_at: NOW.toISOString(),
      });
      return {
        data: [{
          from_user_id: params.p_from_user_id,
          to_user_id: params.p_to_user_id,
          previous_owner_active: params.p_keep_previous_owner === true,
        }],
        error: null,
      };
    }

    return { data: [], error: null };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@supabase/supabase-js') return { createClient: () => supabaseMock };
  return originalLoad.call(this, request, parent, isMain);
};

process.env.SUPABASE_URL = 'https://project.supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-mock';
process.env.SITE_URL = SITE_ORIGIN;

const adminApi = require(path.join(ROOT, 'lib/admin-api.js'));
const handlers = {
  session: require(path.join(ROOT, 'lib/admin/handlers/session.js')),
  administrators: require(path.join(ROOT, 'lib/admin/handlers/administrators.js')),
  invitations: require(path.join(ROOT, 'lib/admin/handlers/invitations.js')),
  accept: require(path.join(ROOT, 'lib/admin/handlers/invitations/accept.js')),
  ownership: require(path.join(ROOT, 'lib/admin/handlers/ownership.js')),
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

function req(method, body, options = {}) {
  return {
    method,
    body,
    query: options.query || {},
    headers: {
      authorization: options.token === null ? undefined : `Bearer ${options.token || 'owner-token'}`,
      origin: options.origin,
    },
  };
}

async function call(handler, request) {
  const res = makeRes();
  await handler(request, res);
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

function hash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function seedInvitation(email, overrides = {}, token = 's'.repeat(43)) {
  const row = {
    id: crypto.randomUUID(),
    email,
    token_hash: hash(token),
    status: 'pending',
    expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    invited_by: OWNER_ID,
    accepted_at: null,
    revoked_at: null,
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...overrides,
  };
  state.invitations.push(row);
  return { row, token };
}

function lastRedirect() {
  const link = state.authInvites[state.authInvites.length - 1]
    || state.otpLinks[state.otpLinks.length - 1];
  if (!link) throw new Error('No Supabase Auth link was sent.');
  return link.options.redirectTo || (link.options && link.options.emailRedirectTo);
}

async function inviteAsOwner(email) {
  const out = await call(handlers.invitations, req('POST', { email }, { origin: SITE_ORIGIN }));
  assert.strictEqual(out.status, 201, JSON.stringify(out.body));
  const normalizedEmail = email.trim().toLowerCase();
  const row = state.invitations.find((item) => item.email === normalizedEmail);
  const redirectTo = lastRedirect();
  const token = new URL(redirectTo).searchParams.get('invite');
  assert.ok(token, 'the redirect contains the invitation token');
  return { out, row, token, redirectTo };
}

function ownerOnlyCases() {
  return [
    ['administrators list', handlers.administrators, 'GET', undefined],
    ['administrators revoke', handlers.administrators, 'DELETE', { userId: ADMIN_ID }],
    ['invitations list', handlers.invitations, 'GET', undefined],
    ['invitation create', handlers.invitations, 'POST', { email: NEW_EMAIL }],
    ['ownership list', handlers.ownership, 'GET', undefined],
    ['ownership transfer', handlers.ownership, 'POST', {
      userId: ADMIN_ID,
      keepPreviousOwner: false,
      confirmation: adminApi.OWNERSHIP_CONFIRMATION,
    }],
  ];
}

function readTree(directory, extensions) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...readTree(full, extensions));
    } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
      files.push(full);
    }
  }
  return files;
}

async function main() {
  const results = [];
  const test = async (name, fn) => {
    resetState();
    try {
      await fn();
      results.push(`PASS ${name}`);
    } catch (error) {
      results.push(`FAIL ${name}: ${error.message}`);
      process.exitCode = 1;
    }
  };

  await test('no browser code or client configuration exposes privileged secrets', () => {
    const clientFiles = readTree(path.join(ROOT, 'admin', 'src'), ['.ts', '.tsx'])
      .map((file) => fs.readFileSync(file, 'utf8'))
      .join('\n');
    assert.ok(!/SUPABASE_SERVICE_ROLE|STRIPE_SECRET|STRIPE_ADMIN_SECRET/i.test(clientFiles));
    assert.ok(!/signUp\(|auth\.admin|inviteUserByEmail|bootstrap/i.test(clientFiles));

    const env = read('.env.example');
    assert.ok(env.includes('INITIAL_OWNER_EMAIL=REPLACE_WITH_DEVELOPER_EMAIL'));
    assert.ok(!/ADMIN_ALLOWED_EMAILS/.test(env + read('lib/admin-api.js')));
    assert.ok(!/georgina|rockyb/i.test(clientFiles + env + read('lib/admin-api.js')));
  });

  await test('initial owner bootstrap is an env-driven script, not an HTTP claim route', () => {
    const script = read('scripts/bootstrap-owner.js');
    assert.ok(script.includes("requiredEnv('INITIAL_OWNER_EMAIL')"));
    assert.ok(script.includes('bootstrap_initial_owner'));
    assert.ok(!/createUser\(|signUp\(|inviteUserByEmail|require\(['"]http['"]\)|createServer|listen\(/i.test(script));
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'api/admin/bootstrap.js')), false);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'api/admin/register.js')), false);
    assert.ok(!/REPLACE_WITH_DEVELOPER_EMAIL/.test(script));
  });

  await test('migration enforces one active owner, hashed invitations and service-role-only functions', () => {
    const sql = read('supabase/migrations/0003_admin_membership.sql');
    assert.ok(/create unique index if not exists admin_profiles_single_active_owner[\s\S]*where role = 'owner' and active = true/i.test(sql));
    assert.ok(sql.includes('token_hash text not null unique'));
    assert.ok(sql.includes("check (token_hash ~ '^[0-9a-f]{64}$')"));
    assert.ok(sql.includes("v_invitation.status <> 'pending'"));
    assert.ok(sql.includes('v_invitation.expires_at <= now()'));
    assert.ok(sql.includes('where user_id = p_user_id and active = true'));
    assert.ok(sql.includes('alter table public.admin_invitations enable row level security'));
    assert.ok(/create policy "Admins read admin profiles"[\s\S]*?using \(user_id = auth\.uid\(\) or public\.is_owner\(\)\)/.test(sql));
    for (const signature of [
      'bootstrap_initial_owner(uuid, text)',
      'accept_admin_invitation(uuid, text, uuid, text, text)',
      'revoke_admin_membership(uuid, uuid, text)',
      'transfer_admin_ownership(uuid, uuid, uuid, text, text, boolean, text)',
    ]) {
      assert.ok(sql.includes(`revoke all on function public.${signature} from public, anon, authenticated`), signature);
      assert.ok(sql.includes(`grant execute on function public.${signature} to service_role`), signature);
    }
  });

  await test('product image storage hardening removes direct admin writes but preserves public reads', () => {
    const baseline = read('supabase/migrations/0002_admin_rls_storage.sql');
    const hardening = read('supabase/migrations/0004_harden_product_image_storage.sql');

    assert.ok(/create policy "Public reads product images"[\s\S]*?on storage\.objects for select to anon, authenticated[\s\S]*?using \(bucket_id = 'product-images'\)/i.test(baseline));
    assert.ok(/create policy "Admins manage product images"/i.test(baseline), 'baseline policy exists before hardening');

    assert.ok(/drop policy if exists "Admins manage product images" on storage\.objects;/i.test(hardening));
    assert.ok(!/create policy/i.test(hardening), 'hardening migration must not add new Storage policies');
    assert.ok(!/grant\s+/i.test(hardening), 'hardening migration must not grant Storage permissions');
    assert.ok(!/insert\s+into\s+storage\./i.test(hardening), 'hardening migration must not modify storage buckets/objects');
    assert.ok(/signed upload url/i.test(hardening), 'migration documents the signed-upload flow');

    // Server-authorized signed-upload flow remains intact (service-role client).
    const uploadRoute = read('lib/admin/handlers/product-image.js');
    assert.ok(uploadRoute.includes('createSignedUploadUrl'));
    assert.ok(uploadRoute.includes('getAdminClient'));
    assert.ok(uploadRoute.includes('PRODUCT_ID_RE'));
    assert.ok(uploadRoute.includes('MAX_IMAGE_BYTES'));
    assert.ok(uploadRoute.includes('ALLOWED_TYPES'));
    const adminApi = read('lib/admin-api.js');
    assert.ok(adminApi.includes("flowType: 'implicit'") || adminApi.includes('getSupabaseAdmin'));

    const frontendApi = read('admin/src/lib/api.ts');
    assert.ok(frontendApi.includes('/product-image') || frontendApi.includes("'product-image'"));
    assert.ok(frontendApi.includes('signedUrl'));
    assert.ok(frontendApi.includes("method: 'PUT'"));
  });

  await test('dashboard palette uses approved colours and rejects receipt/legacy colours', () => {
    const css = read('admin/src/styles.css');
    assert.ok(css.includes('--danger: #E08A7F'));
    assert.ok(css.includes('--success: var(--emerald)'));
    assert.ok(css.includes('--success-text: var(--text)'));
    assert.ok(css.includes('--warning: var(--light-gold)'));
    for (const rejected of ['#F0A79F', '#6FD99B', '#7A2A24', '#0E6B3B', '#D4AF37', '#FFF5E6', '#004D2B', '#0B2419', '#F5D88A']) {
      assert.ok(!css.toUpperCase().includes(rejected.toUpperCase()), rejected);
    }
  });

  await test('supplied Yehonam SVG is copied exactly and used as the default avatar', () => {
    const iconPath = path.join(ROOT, 'admin', 'public', 'icon.svg');
    const iconBuffer = fs.readFileSync(iconPath);
    const icon = iconBuffer.toString('utf8');

    // Exact SHA-256 of the supplied yehonam01.svg asset.
    assert.strictEqual(
      crypto.createHash('sha256').update(iconBuffer).digest('hex'),
      'd210cb541cb2b67373dea2230cce3819c02b7ef232128a7182c74a4d962ccc35',
    );
    assert.ok(icon.includes('viewBox="0 0 318.75 377.999986"'));
    assert.ok(icon.includes('preserveAspectRatio="xMidYMid meet"'));
    assert.ok(!/<script|javascript:/i.test(icon));
    assert.ok(!/href="https?:/i.test(icon));

    const shell = read('admin/src/components/Shell.tsx');
    assert.ok(shell.includes('AdminAvatar'), 'sidebar and topbar use the shared avatar component');
    assert.ok(!shell.includes('initials(displayName)'), 'avatar initials are only a fallback');

    const css = read('admin/src/styles.css');
    assert.ok(css.includes('.avatar-image'));
    assert.ok(css.includes('object-fit: contain'), 'the SVG keeps its aspect ratio');
    assert.ok(css.includes('overflow: hidden'), 'the circular avatar clips safely');
  });

  await test('browser authentication uses PKCE while server-issued links stay implicit', () => {
    const client = read('admin/src/lib/supabase.ts');

    // The browser client picks a flow once, and PKCE is the default.
    assert.ok(client.includes('flowType: initialFlowType()'), 'the flow is chosen when the client is built');
    assert.ok(/function initialFlowType\(\): AuthFlowType/.test(client));
    assert.strictEqual(
      (client.match(/return 'implicit';/g) || []).length,
      3,
      'implicit is only ever chosen for a guarded callback',
    );
    assert.ok(client.includes('path !== INVITE_ROUTE && path !== RESET_ROUTE) return \'pkce\''), 'other routes stay on PKCE');
    assert.ok(client.includes("searchParams().has('invite')"), 'the invitation token is required');
    assert.ok(client.includes("fragmentParams().has('access_token')"), 'an implicit grant must be present');
    assert.ok(client.includes('persistSession: true'), 'sessions persist across reloads');
    assert.ok(client.includes('autoRefreshToken: true'), 'tokens refresh automatically');
    assert.ok(client.includes('detectSessionInUrl: true'), 'callback URLs are still consumed');

    // Password sign-in, recovery and logout are the browser-initiated entry
    // points and all remain on the shared client.
    const auth = read('admin/src/lib/auth.tsx');
    assert.ok(auth.includes('signInWithPassword'));
    assert.ok(auth.includes('/api/admin/password-reset'), 'password reset is sent through the Yehonam email route');
    assert.ok(!auth.includes('resetPasswordForEmail'), 'Supabase reset email is no longer used');    
    assert.ok(auth.includes('/api/admin/password-reset'), 'password reset is sent through the Yehonam email route');
    assert.ok(auth.includes('updateUser'));
    assert.ok(auth.includes('signOut()'));
    assert.ok(auth.includes('onAuthStateChange'));

    // Server-issued invitation and magic-link emails must stay implicit: a
    // challenge minted here could never be completed by the recipient's
    // browser, which would silently break every invitation.
    const server = read('lib/admin-api.js');
    assert.ok(server.includes("flowType: 'implicit'"));
    assert.ok(server.includes('persistSession: false'));
    assert.ok(server.includes('detectSessionInUrl: false'));

    // The invitation redirect keeps its own route and token.
    assert.ok(server.includes("new URL('/admin/accept-invite', base)"));
    assert.ok(server.includes("url.searchParams.set('invite', token)"));

    // The router is path-based, so a `?code=` query or a cleared fragment can
    // never change which screen renders.
    const router = read('admin/src/lib/router.ts');
    assert.ok(router.includes('window.location.pathname'));
    assert.ok(!router.includes('window.location.hash'));

    // PKCE changes nothing about the server authorization boundary.
    assert.ok(server.includes('profile.active !== true'), 'inactive profiles are rejected on every request');
    assert.ok(server.includes("profile.role !== 'owner' && profile.role !== 'admin'"), 'the role is re-read per request');
    assert.ok(server.includes("options.requireOwner && !profile.isOwner"), 'owner-only routes are checked server-side');

    const docs = read('docs/admin-api.md');
    assert.ok(/PKCE/.test(docs) && /implicit/.test(docs), 'the flow split is documented');
  });

  await test('invitation acceptance accepts a profile-less session and still matches the email', async () => {
    const accept = read('lib/admin/handlers/invitations/accept.js');
    assert.ok(accept.includes("authMode: 'authenticated'"), 'acceptance needs a session, not an existing profile');
    assert.ok(!accept.includes("authMode: 'owner'"), 'acceptance is not an owner route');
    assert.strictEqual(state.profiles.some((row) => row.user_id === INVITEE_ID), false, 'no profile exists yet');

    const { token } = await inviteAsOwner(INVITEE_EMAIL);

    // A valid session for the wrong person is still refused server-side.
    const mismatched = await call(handlers.accept, req('POST', { token }, { token: 'owner-token', origin: SITE_ORIGIN }));
    assert.strictEqual(mismatched.status, 403);

    const accepted = await call(handlers.accept, req('POST', { token }, { token: 'invitee-token', origin: SITE_ORIGIN }));
    assert.strictEqual(accepted.status, 200);
    assert.ok(state.profiles.some((row) => row.user_id === INVITEE_ID && row.active === true));
  });

  await test('every privileged endpoint rejects an unauthenticated request', async () => {
    const cases = [
      ['session', handlers.session, 'GET', undefined],
      ...ownerOnlyCases(),
      ['accept invitation', handlers.accept, 'POST', { token: 'a'.repeat(43) }],
    ];
    for (const [name, handler, method, body] of cases) {
      const out = await call(handler, req(method, body, { token: null }));
      assert.strictEqual(out.status, 401, `${name} accepted an unauthenticated request`);
    }
    assert.strictEqual(state.authInvites.length, 0);
    assert.strictEqual(state.rpcCalls.length, 0);
  });

  await test('a valid Auth user without administrator access cannot use the dashboard', async () => {
    for (const [name, handler, method, body] of [
      ['session', handlers.session, 'GET', undefined],
      ...ownerOnlyCases(),
    ]) {
      const out = await call(handler, req(method, body, { token: 'outsider-token' }));
      assert.strictEqual(out.status, 403, `${name} accepted a non-administrator`);
    }
    assert.strictEqual(state.rpcCalls.length, 0);
    assert.strictEqual(state.authInvites.length, 0);
  });

  await test('a revoked administrator loses access on the next request', async () => {
    const session = await call(handlers.session, req('GET', undefined, { token: 'revoked-token' }));
    assert.strictEqual(session.status, 403);
    for (const [name, handler, method, body] of ownerOnlyCases()) {
      const out = await call(handler, req(method, body, { token: 'revoked-token' }));
      assert.strictEqual(out.status, 403, `${name} accepted a revoked administrator`);
    }
    assert.strictEqual(state.rpcCalls.length, 0);
  });

  await test('an invited administrator has dashboard access but no owner controls', async () => {
    const session = await call(handlers.session, req('GET', undefined, { token: 'admin-token' }));
    assert.strictEqual(session.status, 200);
    assert.strictEqual(session.body.profile.role, 'admin');
    assert.strictEqual(session.body.profile.isOwner, false);

    for (const [name, handler, method, body] of ownerOnlyCases()) {
      const out = await call(handler, req(method, body, { token: 'admin-token' }));
      assert.strictEqual(out.status, 403, `${name} accepted an invited administrator`);
    }
    assert.strictEqual(state.rpcCalls.length, 0);
    assert.strictEqual(state.authInvites.length, 0);
  });

  await test('owner invitation stores only a hash and asks Supabase Auth to send the link', async () => {
    const { out, row, token, redirectTo } = await inviteAsOwner(` ${NEW_EMAIL.toUpperCase()} `);
    assert.strictEqual(row.email, NEW_EMAIL);
    assert.ok(/^[0-9a-f]{64}$/.test(row.token_hash));
    assert.strictEqual(row.token_hash, hash(token));
    assert.ok(!Object.prototype.hasOwnProperty.call(row, 'token'));
    assert.ok(!JSON.stringify(out.body).includes(token));

    const url = new URL(redirectTo);
    assert.strictEqual(url.pathname, '/admin/accept-invite');
    assert.strictEqual(url.searchParams.get('invite'), token);
    assert.strictEqual(state.authInvites.length, 1);
    assert.strictEqual(state.authInvites[0].email, NEW_EMAIL);
    assert.strictEqual(state.otpLinks.length, 0);
    assert.ok(new Date(row.expires_at).getTime() > Date.now());
  });

  await test('existing Auth users receive a no-create magic link; new users receive an invite', async () => {
    await inviteAsOwner(REINVITE_EMAIL);
    assert.strictEqual(state.authInvites.length, 0);
    assert.strictEqual(state.otpLinks.length, 1);
    assert.strictEqual(state.otpLinks[0].options.shouldCreateUser, false);

    await inviteAsOwner(NEW_EMAIL);
    assert.strictEqual(state.authInvites.length, 1);
  });

  await test('invitations reject malformed input, duplicate memberships and duplicate pending links', async () => {
    const badEmail = await call(handlers.invitations, req('POST', { email: 'not-an-email' }, { origin: SITE_ORIGIN }));
    assert.strictEqual(badEmail.status, 400);

    for (const expiresInHours of [0.25, 0.5, 1, 24, 168, 30 / 60, 'many']) {
      const badExpiry = await call(
        handlers.invitations,
        req('POST', { email: NEW_EMAIL, expiresInHours }, { origin: SITE_ORIGIN }),
      );
      assert.strictEqual(badExpiry.status, 400, `${expiresInHours} should be rejected`);
      assert.match(badExpiry.body.error, /15 minutes/i);
    }

    await inviteAsOwner(NEW_EMAIL);
    const duplicate = await call(handlers.invitations, req('POST', { email: NEW_EMAIL }, { origin: SITE_ORIGIN }));
    assert.strictEqual(duplicate.status, 409);
    assert.strictEqual(state.authInvites.length, 1);

    state.authUsers.set(ADMIN_ID, { id: ADMIN_ID, email: ADMIN_EMAIL, email_confirmed_at: NOW.toISOString() });
    const activeAdmin = await call(handlers.invitations, req('POST', { email: ADMIN_EMAIL }, { origin: SITE_ORIGIN }));
    assert.strictEqual(activeAdmin.status, 409);
  });

  await test('new invitations expire exactly 15 minutes after creation and reject expiry overrides', async () => {
    const realNow = Date.now;
    const fixed = Date.parse('2026-01-01T12:00:00.000Z');
    Date.now = () => fixed;
    try {
      const { row } = await inviteAsOwner(NEW_EMAIL);
      assert.strictEqual(row.expires_at, new Date(fixed + 15 * 60 * 1000).toISOString());
      assert.strictEqual(new Date(row.expires_at).getTime() - fixed, 15 * 60 * 1000);

      for (const body of [
        { email: REINVITE_EMAIL, expiresInHours: 1 },
        { email: REINVITE_EMAIL, expiresInHours: 24 },
        { email: REINVITE_EMAIL, expiresInHours: 168 },
        { email: REINVITE_EMAIL, expiresAt: new Date(fixed + 60 * 60 * 1000).toISOString() },
        { email: REINVITE_EMAIL, ttl: 60 },
      ]) {
        const out = await call(handlers.invitations, req('POST', body, { origin: SITE_ORIGIN }));
        assert.strictEqual(out.status, 400, JSON.stringify(body));
        assert.match(out.body.error, /15 minutes/i);
      }
    } finally {
      Date.now = realNow;
    }
  });

  await test('invitation status reflects expiry and only pending invitations can be revoked', async () => {
    const expired = seedInvitation(NEW_EMAIL, { expires_at: new Date(Date.now() - 1000).toISOString() });
    const list = await call(handlers.invitations, req('GET', undefined, { token: 'owner-token' }));
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.find((item) => item.id === expired.row.id).status, 'expired');

    const expirePatch = await call(handlers.invitations, req('PATCH', { id: expired.row.id }, { origin: SITE_ORIGIN }));
    assert.strictEqual(expirePatch.status, 200);
    assert.strictEqual(expirePatch.body.status, 'expired');

    const { row } = await inviteAsOwner(INVITEE_EMAIL);
    const revoke = await call(handlers.invitations, req('PATCH', { id: row.id }, { origin: SITE_ORIGIN }));
    assert.strictEqual(revoke.status, 200);
    assert.strictEqual(revoke.body.status, 'revoked');
    assert.ok(revoke.body.revokedAt);

    const accepted = seedInvitation(NEW_EMAIL, { status: 'accepted' });
    const acceptedPatch = await call(handlers.invitations, req('PATCH', { id: accepted.row.id }, { origin: SITE_ORIGIN }));
    assert.strictEqual(acceptedPatch.status, 409);

    const nonOwner = await call(handlers.invitations, req('POST', { email: NEW_EMAIL }, { token: 'admin-token', origin: SITE_ORIGIN }));
    assert.strictEqual(nonOwner.status, 403);
  });

  await test('acceptance verifies email, token, status and expiry server-side', async () => {
    const { row, token } = await inviteAsOwner(INVITEE_EMAIL);

    const wrongEmail = await call(handlers.accept, req('POST', { token }, { token: 'owner-token', origin: SITE_ORIGIN }));
    assert.strictEqual(wrongEmail.status, 403);

    const malformed = await call(handlers.accept, req('POST', { token: 'short' }, { token: 'invitee-token', origin: SITE_ORIGIN }));
    assert.strictEqual(malformed.status, 400);

    const unknown = await call(handlers.accept, req('POST', { token: 'z'.repeat(43) }, { token: 'invitee-token', origin: SITE_ORIGIN }));
    assert.strictEqual(unknown.status, 403);

    const expired = seedInvitation(REINVITE_EMAIL, { expires_at: new Date(Date.now() - 1000).toISOString() });
    const expiredAccept = await call(
      handlers.accept,
      req('POST', { token: 's'.repeat(43) }, { token: 'reinvite-token', origin: SITE_ORIGIN }),
    );
    assert.strictEqual(expiredAccept.status, 409, expired.row.email);

    const valid = await call(handlers.accept, req('POST', { token }, { token: 'invitee-token', origin: SITE_ORIGIN }));
    assert.strictEqual(valid.status, 200);
    assert.strictEqual(valid.body.profile.role, 'admin');
    assert.strictEqual(row.status, 'accepted');
    assert.strictEqual(row.accepted_by, INVITEE_ID);
    assert.ok(state.profiles.some((item) => item.user_id === INVITEE_ID && item.active && item.role === 'admin'));

    const rpc = state.rpcCalls.find((item) => item.name === 'accept_admin_invitation');
    assert.ok(rpc, 'acceptance uses the atomic SQL function');
    assert.strictEqual(rpc.params.p_token_hash, hash(token));
    assert.strictEqual(rpc.params.p_user_id, INVITEE_ID);
    assert.strictEqual(rpc.params.p_email, INVITEE_EMAIL);

    const reused = await call(handlers.accept, req('POST', { token }, { token: 'invitee-token', origin: SITE_ORIGIN }));
    assert.strictEqual(reused.status, 409);
  });

  await test('invitation boundary, revoked and reused acceptance are enforced', async () => {
    const realNow = Date.now;
    const fixed = Date.parse('2026-01-01T12:00:00.000Z');
    Date.now = () => fixed;
    try {
      const boundary = seedInvitation(INVITEE_EMAIL, {
        expires_at: new Date(fixed).toISOString(),
        created_at: new Date(fixed - 15 * 60 * 1000).toISOString(),
      });
      const boundaryAccept = await call(handlers.accept, req('POST', { token: boundary.token }, { token: 'invitee-token', origin: SITE_ORIGIN }));
      assert.strictEqual(boundaryAccept.status, 409);
      assert.match(boundaryAccept.body.error, /expired/i);

      const revoked = seedInvitation(REINVITE_EMAIL, {
        status: 'revoked',
        revoked_at: new Date(fixed - 60 * 1000).toISOString(),
      }, 'r'.repeat(43));
      const revokedAccept = await call(handlers.accept, req('POST', { token: revoked.token }, { token: 'reinvite-token', origin: SITE_ORIGIN }));
      assert.strictEqual(revokedAccept.status, 409);
    } finally {
      Date.now = realNow;
    }
  });

  await test('an active admin cannot accept a duplicate invitation', async () => {
    const { token } = await inviteAsOwner(INVITEE_EMAIL);
    state.rpcErrors.set('accept_admin_invitation', { code: '23505', message: 'Administrator already active' });
    const out = await call(handlers.accept, req('POST', { token }, { token: 'invitee-token', origin: SITE_ORIGIN }));
    assert.strictEqual(out.status, 409);
    assert.strictEqual(state.invitations[0].status, 'pending');
  });

  await test('only the owner can revoke administrators and admins lose access immediately', async () => {
    const nonOwner = await call(
      handlers.administrators,
      req('DELETE', { userId: ADMIN_ID }, { token: 'admin-token', origin: SITE_ORIGIN }),
    );
    assert.strictEqual(nonOwner.status, 403);
    assert.strictEqual(state.rpcCalls.length, 0);

    const self = await call(
      handlers.administrators,
      req('DELETE', { userId: OWNER_ID }, { token: 'owner-token', origin: SITE_ORIGIN }),
    );
    assert.strictEqual(self.status, 400);
    assert.strictEqual(state.rpcCalls.length, 0);

    const list = await call(handlers.administrators, req('GET'));
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.find((item) => item.userId === ADMIN_ID).email, ADMIN_EMAIL);

    const revoke = await call(
      handlers.administrators,
      req('DELETE', { userId: ADMIN_ID }, { token: 'owner-token', origin: SITE_ORIGIN }),
    );
    assert.strictEqual(revoke.status, 200);
    assert.strictEqual(revoke.body.active, false);

    const rpc = state.rpcCalls.find((item) => item.name === 'revoke_admin_membership');
    assert.ok(rpc);
    assert.strictEqual(rpc.params.p_actor_id, OWNER_ID);
    assert.strictEqual(rpc.params.p_user_id, ADMIN_ID);
    assert.strictEqual(rpc.params.p_email, ADMIN_EMAIL);

    const after = await call(handlers.session, req('GET', undefined, { token: 'admin-token' }));
    assert.strictEqual(after.status, 403);
  });

  await test('ownership transfer requires confirmation, a different active admin and the owner role', async () => {
    const body = { userId: ADMIN_ID, keepPreviousOwner: false, confirmation: adminApi.OWNERSHIP_CONFIRMATION };

    const nonOwner = await call(handlers.ownership, req('POST', body, { token: 'admin-token', origin: SITE_ORIGIN }));
    assert.strictEqual(nonOwner.status, 403);

    const missingConfirmation = await call(
      handlers.ownership,
      req('POST', { ...body, confirmation: '' }, { origin: SITE_ORIGIN }),
    );
    assert.strictEqual(missingConfirmation.status, 400);

    const self = await call(
      handlers.ownership,
      req('POST', { ...body, userId: OWNER_ID }, { origin: SITE_ORIGIN }),
    );
    assert.strictEqual(self.status, 400);

    state.profiles.find((item) => item.user_id === ADMIN_ID).active = false;
    const inactiveRecipient = await call(handlers.ownership, req('POST', body, { origin: SITE_ORIGIN }));
    assert.strictEqual(inactiveRecipient.status, 409);
    assert.strictEqual(state.rpcCalls.length, 0);
  });

  await test('ownership transfer is atomic, audited and removes the former owner by default', async () => {
    const out = await call(handlers.ownership, req('POST', {
      userId: ADMIN_ID,
      keepPreviousOwner: false,
      note: 'Documented handover',
      confirmation: adminApi.OWNERSHIP_CONFIRMATION,
    }, { origin: SITE_ORIGIN }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.toUserId, ADMIN_ID);
    assert.strictEqual(out.body.previousOwnerActive, false);

    const rpc = state.rpcCalls.find((item) => item.name === 'transfer_admin_ownership');
    assert.ok(rpc);
    assert.strictEqual(rpc.params.p_actor_id, OWNER_ID);
    assert.strictEqual(rpc.params.p_from_user_id, OWNER_ID);
    assert.strictEqual(rpc.params.p_to_user_id, ADMIN_ID);
    assert.strictEqual(rpc.params.p_from_email, OWNER_EMAIL);
    assert.strictEqual(rpc.params.p_to_email, ADMIN_EMAIL);
    assert.strictEqual(rpc.params.p_keep_previous_owner, false);

    const formerOwnerSession = await call(handlers.session, req('GET', undefined, { token: 'owner-token' }));
    assert.strictEqual(formerOwnerSession.status, 403);
    const formerOwnerOwnerRoute = await call(handlers.administrators, req('GET', undefined, { token: 'owner-token' }));
    assert.strictEqual(formerOwnerOwnerRoute.status, 403);

    const newOwnerSession = await call(handlers.session, req('GET', undefined, { token: 'admin-token' }));
    assert.strictEqual(newOwnerSession.status, 200);
    assert.strictEqual(newOwnerSession.body.profile.role, 'owner');
    const newOwnerRoute = await call(handlers.administrators, req('GET', undefined, { token: 'admin-token' }));
    assert.strictEqual(newOwnerRoute.status, 200);

    const history = await call(handlers.ownership, req('GET', undefined, { token: 'admin-token' }));
    assert.strictEqual(history.status, 200);
    assert.strictEqual(history.body[0].toEmail, ADMIN_EMAIL);
    assert.strictEqual(history.body[0].note, 'Documented handover');
    assert.strictEqual(history.body[0].previousOwnerActive, false);
  });

  await test('a retained former owner stays an administrator but cannot use owner controls', async () => {
    const out = await call(handlers.ownership, req('POST', {
      userId: ADMIN_ID,
      keepPreviousOwner: true,
      confirmation: adminApi.OWNERSHIP_CONFIRMATION,
    }, { origin: SITE_ORIGIN }));
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.previousOwnerActive, true);

    const formerOwnerSession = await call(handlers.session, req('GET', undefined, { token: 'owner-token' }));
    assert.strictEqual(formerOwnerSession.status, 200);
    assert.strictEqual(formerOwnerSession.body.profile.role, 'admin');
    const ownerRoute = await call(handlers.ownership, req('GET', undefined, { token: 'owner-token' }));
    assert.strictEqual(ownerRoute.status, 403);
    const invite = await call(
      handlers.invitations,
      req('POST', { email: NEW_EMAIL }, { token: 'owner-token', origin: SITE_ORIGIN }),
    );
    assert.strictEqual(invite.status, 403);
    assert.strictEqual(state.authInvites.length, 0);
  });

  console.log(results.join('\n'));
  const failed = results.filter((line) => line.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
