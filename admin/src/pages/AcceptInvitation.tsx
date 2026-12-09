import { useEffect, useState } from 'react';
import { adminApi, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ADMIN_BASE } from '../lib/router';
import { authCallbackError, supabase } from '../lib/supabase';
import { LoadingState, Notice } from '../components/ui';

type InviteState = 'loading' | 'success' | 'error' | 'password';

export function AcceptInvitation() {
  const auth = useAuth();
  const [state, setState] = useState<InviteState>('loading');
  const [message, setMessage] = useState('Verifying your invitation…');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('invite');
    if (!token) {
      setState('error');
      setMessage('This invitation link is missing its token. Request a new invitation from the owner.');
      return;
    }

    if (auth.status === 'loading') return;
    if (auth.status === 'signedOut') {
      setState('error');
      setMessage(
        authCallbackError()
          || 'This invitation link could not be verified. Request a new invitation from the owner and open it promptly.',
      );
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const result = await adminApi.invitations.accept(token);
        if (cancelled) return;
        setMessage(`Administrator access confirmed as ${result.profile?.email || 'your account'}.`);
        setState('password');
      } catch (error) {
        if (cancelled) return;
        setState('error');
        setMessage(
          error instanceof ApiError || error instanceof Error
            ? error.message
            : 'Unable to accept this invitation.',
        );
      }
    })();

    return () => { cancelled = true; };
  }, [auth.status]);

  const openDashboard = () => {
    setState('success');
    setMessage('Opening the dashboard…');
    window.setTimeout(() => window.location.assign(ADMIN_BASE), 800);
  };

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (password.length < 12) {
      setFormError('Use at least 12 characters.');
      return;
    }
    if (password !== confirm) {
      setFormError('The two passwords do not match.');
      return;
    }
    if (!supabase) {
      setFormError('Authentication is not configured.');
      return;
    }
    setSaving(true);
    try {
      await auth.resetPassword(password);
      openDashboard();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to save your password.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="login">
      <section className="login-brand">
        <span className="logo lg">Y</span>
        <h2>Secure administrator invitation</h2>
        <p>Yehonam store management</p>
      </section>
      <section className="login-panel">
        <div className="login-form">
          <p className="eyebrow">Invitation</p>
          <h1>{state === 'password' ? 'Set your password' : 'Accept access'}</h1>

          {state === 'loading' && <LoadingState label={message} />}

          {state === 'error' && (
            <>
              <Notice tone="error">{message}</Notice>
              <p className="small muted">
                Invitations are issued only by the platform owner. They expire 15 minutes after they are issued.
                Expired, revoked and reused links cannot be accepted. If your link expired, ask the administrator to
                send a new invitation.
              </p>
            </>
          )}

          {state === 'success' && <Notice tone="success">{message}</Notice>}

          {state === 'password' && (
            <>
              <Notice tone="success">{message}</Notice>
              <p className="small muted">
                Set a password so you can sign in later. You can also skip this and sign in with an emailed link.
              </p>
              <form onSubmit={savePassword} className="form-grid">
                <label>
                  New password
                  <input
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                  />
                </label>
                <label>
                  Confirm password
                  <input
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    required
                  />
                </label>
                {formError && <Notice tone="error">{formError}</Notice>}
                <div className="actions">
                  <button type="submit" className="btn primary" disabled={saving}>
                    {saving ? 'Saving…' : 'Save password'}
                  </button>
                  <button type="button" className="btn" onClick={openDashboard} disabled={saving}>
                    Skip for now
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </section>
    </div>
  );
}