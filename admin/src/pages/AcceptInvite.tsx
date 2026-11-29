import { useState, type FormEvent } from 'react';
import { Mail, User } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { authPath, navigate } from '../lib/router';
import { AuthShell, PasswordInput } from './AuthShell';
import { LoadingState, Notice } from '../components/ui';

export function AcceptInvite() {
  const { status, profile, acceptInvite, configurationError } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^[A-Za-z0-9_-]{3,40}$/.test(username)) {
      setError('Username must be 3–40 letters, numbers, underscores or hyphens.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await acceptInvite(username, password);
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to finish account setup.');
    } finally {
      setBusy(false);
    }
  };

  if (status === 'loading') {
    return <AuthShell eyebrow="Administrator invitation" title="Checking invitation…" description="Please wait." notice={configurationError}><LoadingState label="Verifying invitation" /></AuthShell>;
  }

  if (status !== 'signedIn' && !done) {
    return (
      <AuthShell eyebrow="Administrator invitation" title="Invitation required." description="Open the invitation link sent by the store owner." notice={configurationError}>
        <div className="auth-form">
          <button type="button" className="btn primary block" onClick={() => navigate(authPath('login'))}>Back to sign in</button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      eyebrow="Administrator invitation"
      title={done ? 'Account ready.' : 'Set up your account.'}
      description={done ? 'You can now sign in to the dashboard.' : 'Confirm your details and choose a password.'}
      notice={configurationError}
    >
      {done ? (
        <div className="auth-form">
          <Notice tone="success">Your administrator account is ready.</Notice>
          <button type="button" className="btn primary block" onClick={() => navigate(authPath('login'))}>Sign in</button>
        </div>
      ) : (
        <form className="auth-form" onSubmit={submit} noValidate>
          <label className="field">
            <span>Username</span>
            <div className="input-wrap">
              <User size={16} />
              <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" />
            </div>
          </label>
          <label className="field">
            <span>Email address</span>
            <div className="input-wrap">
              <Mail size={16} />
              <input value={profile?.email ?? ''} readOnly aria-label="Invited email address" />
            </div>
            <small className="muted">This email comes from your invitation and cannot be changed here.</small>
          </label>
          <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" label="Password" />
          <PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" label="Confirm password" error={error} />
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Finish setup'}</button>
        </form>
      )}
    </AuthShell>
  );
}
