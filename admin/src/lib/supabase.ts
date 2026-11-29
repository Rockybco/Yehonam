import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { ADMIN_BASE } from './router';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

/**
 * The browser only ever receives the public anon key. All privileged work is
 * performed by Vercel functions using the service role key server-side.
 */
export const supabaseConfigured = Boolean(url && anonKey && /^https:\/\//i.test(url));

export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(url!, anonKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'implicit',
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
