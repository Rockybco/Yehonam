import { useState, type FormEvent } from 'react';
import { Mail } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { authPath, navigate } from '../lib/router';
import { AuthShell, PasswordInput } from './AuthShell';

export function Login({ onAuthenticated }: { onAuthenticated?: () => void }) {
  const { signIn, configurationError } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: typeof errors = {};
    if (!/^\S+@\S+\.\S+$/.test(email)) found.email = 'Enter a valid email address.';
    if (password.length < 8) found.password = 'Password must be at least 8 characters.';
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setBusy(true);
    try {
      await signIn(email, password);
      onAuthenticated?.();
    } catch (error) {
      setErrors({ form: error instanceof Error ? error.message : 'Unable to sign in.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      eyebrow="Administrator"
      title="Welcome back."
      description="Sign in to manage your Yehonam store."
      notice={configurationError}
    >
      <form className="auth-form" onSubmit={submit} noValidate>
        <label className="field">
          <span>Email</span>
          <div className="input-wrap">
            <Mail size={16} />
            <input type="email" autoComplete="email" value={email} aria-invalid={Boolean(errors.email)} onChange={(event) => setEmail(event.target.value)} />
          </div>
          {errors.email && <small className="error" role="alert">{errors.email}</small>}
        </label>

        <PasswordInput value={password} onChange={setPassword} error={errors.password} />

        {errors.form && <p className="error" role="alert">{errors.form}</p>}

        <button type="submit" className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <button type="button" className="link-btn" onClick={() => navigate(authPath('forgot-password'))}>Forgot your password?</button>
        <p className="muted small">Administrator accounts are invite-only. Contact the store owner if you need access.</p>
      </form>
    </AuthShell>
  );
}
