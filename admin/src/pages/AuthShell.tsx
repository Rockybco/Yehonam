import { useState, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Notice } from '../components/ui';

export function AuthShell({ eyebrow, title, description, notice, children }: {
  eyebrow: string;
  title: string;
  description: string;
  notice?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="login">
      <aside className="login-brand">
        <span className="logo lg">Y</span>
        <h2>Yehonam</h2>
        <p>Suds, Hair &amp; Body</p>
      </aside>
      <main className="login-panel">
        <div className="login-form">
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          <p className="muted">{description}</p>
          {notice && <Notice tone="error">{notice}</Notice>}
          {children}
        </div>
      </main>
    </div>
  );
}

export function PasswordInput({ value, onChange, autoComplete = 'current-password', label = 'Password', error }: {
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  label?: string;
  error?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="field">
      <span>{label}</span>
      <div className="input-wrap">
        <input
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={value}
          aria-invalid={Boolean(error)}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="toggle"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? 'Hide password' : 'Show password'}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      {error && <small className="error" role="alert">{error}</small>}
    </label>
  );
}
