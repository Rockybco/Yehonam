import { useState, type FormEvent } from 'react';
import { CheckCircle2, Mail } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { authPath, navigate } from '../lib/router';
import { AuthShell } from './AuthShell';

export function ForgotPassword() {
  const { requestPasswordReset, configurationError } = useAuth();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await requestPasswordReset(email);
      setSent(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to send recovery email.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      eyebrow="Account recovery"
      title="Reset your password."
      description="Enter your administrator email and Supabase Auth will send a secure recovery link."
      notice={configurationError}
    >
      {sent ? (
        <div className="auth-form">
          <div className="notice notice-success"><CheckCircle2 size={16} /> Recovery email sent. Open the link in this browser to choose a new password.</div>
          <button type="button" className="btn block" onClick={() => navigate(authPath('login'))}>Back to sign in</button>
        </div>
      ) : (
        <form className="auth-form" onSubmit={submit} noValidate>
          <label className="field">
            <span>Email</span>
            <div className="input-wrap">
              <Mail size={16} />
              <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
            </div>
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? 'Sending…' : 'Send recovery link'}</button>
          <button type="button" className="link-btn" onClick={() => navigate(authPath('login'))}>Back to sign in</button>
        </form>
      )}
    </AuthShell>
  );
}
