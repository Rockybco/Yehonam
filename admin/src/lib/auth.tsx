import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AdminProfile } from '../data/types';
import { adminApi, ApiError } from './api';
import { ADMIN_BASE, authPath, navigate } from './router';
import { supabase, supabaseConfigured } from './supabase';

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

type AuthContextValue = {
  status: AuthStatus;
  profile: AdminProfile | null;
  configurationError: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  resetPassword: (password: string) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

const NOT_CONFIGURED =
  'Admin authentication is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to the deployment, then configure the server-side Supabase variables.';

function messageFrom(error: unknown, fallback: string): string {
  if (error instanceof ApiError || error instanceof Error) return error.message || fallback;
  return fallback;
}

function isAcceptInviteRoute(): boolean {
  return window.location.pathname.replace(/\/+$/, '') === `${ADMIN_BASE}/accept-invite`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [configurationError, setConfigurationError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!supabase || !supabaseConfigured) {
      setStatus('signedOut');
      setProfile(null);
      setConfigurationError(NOT_CONFIGURED);
      return;
    }

    const { data, error } = await supabase.auth.getSession();
    if (error) {
      setStatus('signedOut');
      setProfile(null);
      setConfigurationError(error.message);
      return;
    }

    if (!data.session) {
      setStatus('signedOut');
      setProfile(null);
      setConfigurationError(null);
      return;
    }

    // An invited user has a valid Supabase session but no admin profile until
    // the invitation is accepted. Keep the session alive for that route only.
    if (isAcceptInviteRoute()) {
      setStatus('signedIn');
      setProfile(null);
      setConfigurationError(null);
      return;
    }

    try {
      const result = await adminApi.session();
      if (!result.authenticated || !result.profile) {
        await supabase.auth.signOut();
        setStatus('signedOut');
        setProfile(null);
        setConfigurationError('This account does not have administrator access.');
        return;
      }
      setProfile(result.profile);
      setStatus('signedIn');
      setConfigurationError(null);
    } catch (error) {
      setStatus('signedOut');
      setProfile(null);
      setConfigurationError(messageFrom(error, 'Unable to verify administrator access.'));
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (!supabase) return;

    const { data } = supabase.auth.onAuthStateChange(() => {
      void refresh();
    });
    return () => data.subscription.unsubscribe();
  }, [refresh]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!supabase) throw new Error(NOT_CONFIGURED);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
    await refresh();
  }, [refresh]);

  const signOut = useCallback(async () => {
    if (supabase) await supabase.auth.signOut();
    setStatus('signedOut');
    setProfile(null);
    navigate(authPath('login'), { replace: true });
  }, []);

  // Sent by the server through the Yehonam email sender, so the browser only
  // makes a request. The response is the same whether or not the address exists.
  const requestPasswordReset = useCallback(async (email: string) => {
    const response = await fetch('/api/admin/password-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ email }),
    });
    if (!response.ok) throw new Error('Unable to send the recovery email. Try again shortly.');
  }, []);

  const resetPassword = useCallback(async (password: string) => {
    if (!supabase) throw new Error(NOT_CONFIGURED);
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw new Error(error.message);
    await refresh();
  }, [refresh]);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    profile,
    configurationError,
    signIn,
    signOut,
    requestPasswordReset,
    resetPassword,
  }), [status, profile, configurationError, signIn, signOut, requestPasswordReset, resetPassword]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}