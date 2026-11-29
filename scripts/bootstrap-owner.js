/**
 * One-time, server-side initial owner bootstrap.
 *
 * This is deliberately NOT an HTTP route. It never accepts an email from a
 * browser, never creates an Auth user and never sends an invitation. The real
 * developer email is supplied only through the server-side environment at run
 * time as INITIAL_OWNER_EMAIL.
 *
 * Prerequisite: the developer's Auth user already exists in Supabase Auth with
 * a confirmed email address (created out of band while public signup is off).
 * The user then signs in once. Run this script with the service role key to
 * grant that existing user the single owner profile.
 *
 * Usage (local/server environment only):
 *   INITIAL_OWNER_EMAIL=developer@real-domain.example node scripts/bootstrap-owner.js
 */

const { createClient } = require('@supabase/supabase-js');

const EMAIL_RE = /^\S+@\S+\.\S+$/;
const AUTH_PAGE_SIZE = 200;
const MAX_AUTH_PAGES = 50;

function requiredEnv(name) {
  const value = process.env[name] && process.env[name].trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > 320) throw new Error('INITIAL_OWNER_EMAIL must be a valid email address.');
  return email;
}

function usernameFromEmail(email, userId) {
  const local = email.split('@')[0]
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30) || 'owner';
  const suffix = String(userId).replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
  return `${local}-${suffix}`.slice(0, 40);
}

async function findExistingAuthUser(supabase, email) {
  const matches = [];
  for (let page = 1; page <= MAX_AUTH_PAGES; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: AUTH_PAGE_SIZE });
    if (error) throw new Error(`Unable to inspect Supabase Auth users: ${error.message}`);
    const users = Array.isArray(data && data.users) ? data.users : [];
    for (const user of users) {
      if (typeof user.email === 'string' && user.email.trim().toLowerCase() === email) matches.push(user);
    }
    if (users.length < AUTH_PAGE_SIZE) break;
  }
  return matches;
}

async function main() {
  const url = requiredEnv('SUPABASE_URL');
  const serviceKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  const email = normalizeEmail(requiredEnv('INITIAL_OWNER_EMAIL'));

  const supabase = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const ownerCheck = await supabase
    .from('admin_profiles')
    .select('user_id')
    .eq('role', 'owner')
    .eq('active', true)
    .maybeSingle();
  if (ownerCheck.error) throw new Error(`Unable to check existing owners: ${ownerCheck.error.message}`);
  if (ownerCheck.data) throw new Error('An active owner already exists. Use the dashboard ownership transfer instead.');

  const profileCheck = await supabase.from('admin_profiles').select('user_id');
  if (profileCheck.error) throw new Error(`Unable to check existing profiles: ${profileCheck.error.message}`);
  if ((profileCheck.data || []).length > 0) {
    throw new Error('Initial owner bootstrap is only allowed before any admin profiles exist. Review existing profiles manually.');
  }

  const matches = await findExistingAuthUser(supabase, email);
  if (matches.length !== 1) {
    throw new Error('INITIAL_OWNER_EMAIL must match exactly one existing Supabase Auth user.');
  }

  const user = matches[0];
  if (!user.email_confirmed_at) {
    throw new Error('The initial owner Auth user must have a confirmed email address before bootstrap.');
  }

  const username = usernameFromEmail(email, user.id);
  const { data, error } = await supabase.rpc('bootstrap_initial_owner', {
    p_user_id: user.id,
    p_username: username,
  });
  if (error) throw new Error(`Initial owner bootstrap failed: ${error.message}`);

  const result = Array.isArray(data) ? data[0] : data;
  console.log(`Initial owner profile created for Auth user ${user.id}.`);
  console.log(`Username: ${(result && result.username) || username}. Role: ${(result && result.role) || 'owner'}.`);
}

main().catch((error) => {
  console.error(`[bootstrap-owner] ${error && error.message ? error.message : 'Unknown error'}`);
  process.exitCode = 1;
});
