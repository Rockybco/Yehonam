import { useEffect, useState } from 'react';
import { adminApi, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ADMIN_BASE } from '../lib/router';
import { authCallbackError, supabase } from '../lib/supabase';
import { LoadingState, Notice } from '../components/ui';

type InviteState = 'loading' | 'success' | 'error' | 'password';

const RULES = [
  { label: 'Uppercase letter', test: (value: string) => /[A-Z]/.test(value) },
  { label: 'Lowercase letter', test: (value: string) => /[a-z]/.test(value) },
  { label: '8 characters or more', test: (value: string) => value.length >= 8 },
  { label: 'A number', test: (value: string) => /[0-9]/.test(value) },
  { label: 'A special character', test: (value: string) => /[^A-Za-z0-9]/.test(value) },
];

export function AcceptInvitation() {
  const auth = useAuth();
  const [state, setState] = useState<InviteState>('loading');
  const [message, setMessage] = useState('Verifying your invitation…');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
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

  const allRulesMet = RULES.every((rule) => rule.test(password));
  const matches = confirm.length > 0 && password === confirm;
  const mismatch = confirm.length > 0 && password !== confirm;

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (!allRulesMet) {
      setFormError('Your password does not meet all the requirements yet.');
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
      setState('success');
      setMessage('Password saved. Opening the dashboard…');
      window.setTimeout(() => window.location.assign(ADMIN_BASE), 800);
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
          <h1>{state === 'password' ? 'Create your password' : 'Accept access'}</h1>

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
              <form onSubmit={savePassword} className="form-grid">
                <label>
                  Enter password
                  <div className="actions">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                    />
                    <button type="button" className="btn" onClick={() => setShowPassword((value) => !value)}>
                      {showPassword ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </label>

                <ul className="small" style={{ listStyle: 'none', paddingLeft: 0 }}>
                  {RULES.map((rule) => {
                    const met = rule.test(password);
                    return (
                      <li key={rule.label} style={{ color: met ? '#4caf50' : '#e08a7f' }}>
                        {met ? '✓' : '✗'} {rule.label}
                      </li>
                    );
                  })}
                </ul>

                <label>
                  Confirm password
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    required
                  />
                </label>
                {mismatch && <p className="small" style={{ color: '#e08a7f' }}>Passwords do not match</p>}
                {matches && <p className="small" style={{ color: '#4caf50' }}>Passwords match</p>}

                {formError && <Notice tone="error">{formError}</Notice>}

                <div className="actions">
                  <button type="submit" className="btn primary" disabled={saving || !allRulesMet || !matches}>
                    {saving ? 'Saving…' : 'Save password'}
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