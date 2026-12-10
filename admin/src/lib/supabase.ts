import { createClient, type AuthFlowType, type SupabaseClient } from '@supabase/supabase-js';
import { ADMIN_BASE } from './router';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

/**
 * The browser only ever receives the public anon key. All privileged work is
 * performed by Vercel functions using the service role key server-side.
 */
export const supabaseConfigured = Boolean(url && anonKey && /^https:\/\//i.test(url));

const INVITE_ROUTE = `${ADMIN_BASE}/accept-invite`;
const RESET_ROUTE = `${ADMIN_BASE}/reset-password`;

function currentPath(): string {
  return window.location.pathname.replace(/\/+$/, '');
}

function searchParams(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

function fragmentParams(): URLSearchParams {
  const fragment = window.location.hash.replace(/^#/, '');
  return fragment ? new URLSearchParams(fragment) : new URLSearchParams();
}

/** Reads a callback parameter from the fragment first, then the query string. */
function callbackValue(name: string): string | null {
  return fragmentParams().get(name) ?? searchParams().get(name);
}

function hasCallbackError(): boolean {
  return Boolean(
    callbackValue('error')
    || callbackValue('error_code')
    || callbackValue('error_description'),
  );
}

/**
 * Supabase Auth reports a rejected redirect in two places: an implicit grant
 * puts `error`/`error_code`/`error_description` in the fragment, a PKCE grant
 * puts them in the query string. Read both so a failed link can explain itself
 * instead of looking like a missing link.
 *
 * The raw `error_description` is deliberately never echoed back: it is written
 * by Supabase Auth and can carry implementation detail. Only the codes the
 * dashboard can explain are mapped to a message.
 */
export function authCallbackError(): string | null {
  const code = callbackValue('error_code') || callbackValue('error');
  if (!code) return null;
  if (/expired/i.test(code)) {
    return 'This link has expired. Request a new one and open it promptly.';
  }
  if (/access_denied|invalid_grant|bad_code|code_challenge|verifier|mismatched/i.test(code)) {
    return 'This link is no longer valid. Request a new one and try again.';
  }
  return 'This link could not be verified. Request a new one and try again.';
}

/**
 * Chooses the OAuth flow once, from the URL that loaded this page.
 *
 * PKCE is the default for everything this browser starts itself — password
 * sign-in, session persistence, token refresh and password recovery — because
 * the same browser both creates the code verifier and consumes the auth code.
 *
 * Two redirects cannot be PKCE:
 *
 * 1. Server-issued invitation and magic-link emails. Supabase Auth's
 *    server-side invitation call deliberately rejects a code challenge: the
 *    browser that starts an invitation is never the browser that accepts it,
 *    so there is no verifier to pair with the auth code. Those links always
 *    return an implicit grant in the URL fragment, and a PKCE client refuses
 *    that callback outright, which would break invitation acceptance. The
 *    fragment is still parsed by the Supabase client — never by hand — so
 *    invitations keep working in any browser, including one that has never
 *    visited the dashboard.
 * 2. A rejected redirect. Supabase Auth reports those as an implicit-grant
 *    error, so let the client parse them and surface the real reason.
 *
 * The invitation branch additionally requires the invitation token, so a
 * hand-crafted `/admin/accept-invite` URL without one stays on PKCE.
 */
function initialFlowType(): AuthFlowType {
  if (typeof window === 'undefined') return 'pkce';

  const path = currentPath();
  if (path !== INVITE_ROUTE && path !== RESET_ROUTE) return 'pkce';

  if (hasCallbackError()) return 'implicit';

  if (path === RESET_ROUTE && fragmentParams().get('type') === 'recovery' && fragmentParams().has('access_token')) {
    return 'implicit';
  }

  if (
    path === INVITE_ROUTE
    && searchParams().has('invite')
    && fragmentParams().has('access_token')
  ) {
    return 'implicit';
  }

  return 'pkce';
}

export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(url!, anonKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: initialFlowType(),
      },
    })
  : null;

export async function getAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

export function adminRedirectUrl(route: string): string {
  return `${window.location.origin}${ADMIN_BASE}/${route}`;
}
