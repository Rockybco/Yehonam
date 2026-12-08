import { useState, type FormEvent } from 'react';
import { useAuth } from '../lib/auth';
import { authPath, navigate } from '../lib/router';
import { authCallbackError } from '../lib/supabase';
import { AuthShell, PasswordInput } from './AuthShell';
import { LoadingState } from '../components/ui';

export function ResetPassword() {
  const { status, resetPassword, configurationError } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // A PKCE recovery link is exchanged before this page can render a form. If
  // the exchange never happened — expired link, or a link opened in a different
  // browser from the one that requested it — the reason is in the callback URL.
  const notice = configurationError || authCallbackError();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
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
      await resetPassword(password);
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to update password.');
    } finally {
      setBusy(false);
    }
  };

  if (status === 'loading') {
    return <AuthShell eyebrow="Account recovery" title="Checking recovery link…" description="Please wait." notice={notice}><LoadingState label="Verifying your session" /></AuthShell>;
  }

  if (status !== 'signedIn' && !done) {
    return (
      <AuthShell eyebrow="Account recovery" title="Recovery link required." description="Open the link from your recovery email in this browser to set a new password." notice={notice}>
        <div className="auth-form">
          <button type="button" className="btn primary block" onClick={() => navigate(authPath('forgot-password'))}>Request a new link</button>
          <button type="button" className="link-btn" onClick={() => navigate(authPath('login'))}>Back to sign in</button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      eyebrow="Account recovery"
      title={done ? 'Password updated.' : 'Choose a new password.'}
      description={done ? 'You can now sign in with your new password.' : 'Use at least 8 characters.'}
      notice={notice}
    >
      {done ? (
        <div className="auth-form">
          <button type="button" className="btn primary block" onClick={() => navigate(authPath('login'))}>Sign in</button>
        </div>
      ) : (
        <form className="auth-form" onSubmit={submit} noValidate>
          <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" label="New password" />
          <PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" label="Confirm password" error={error} />
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Update password'}</button>
        </form>
      )}
    </AuthShell>
  );
}
