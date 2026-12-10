import { useEffect, type ReactNode } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { initials } from '../utils';

export type Tone = 'success' | 'error' | 'info';
export type Toast = { id: number; message: string; tone: Tone };

export function Badge({ tone, dot, children }: { tone: string; dot?: boolean; children: ReactNode }) {
  return <span className={`badge badge-${tone}${dot ? ' badge-dot' : ''}`}>{children}</span>;
}

export function Thumb({ name }: { name: string }) {
  return <span className="thumb" aria-hidden="true">{initials(name)}</span>;
}

export function StatCard({ label, value, icon, hint }: { label: string; value: string | number; icon: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-icon">{icon}</div>
      <div>
        <p className="muted">{label}</p>
        <strong className="stat-value">{value}</strong>
        {hint && <small className="muted">{hint}</small>}
      </div>
    </div>
  );
}

export function EmptyState({ title, text }: { title: string; text: string }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      <p className="muted">{text}</p>
    </div>
  );
}

export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="state-block" role="status" aria-live="polite">
      <div className="brand-loader" aria-hidden="true">
        <svg viewBox="0 0 64 64" width="64" height="64" className="brand-loader-svg">
          <circle className="brand-loader-track" cx="32" cy="32" r="26" />
          <circle className="brand-loader-arc" cx="32" cy="32" r="26" pathLength="100" />
          <text className="brand-loader-mark" x="32" y="40" textAnchor="middle">Y</text>
        </svg>
      </div>
      <p className="muted">{label}</p>
    </div>
  );
}

export function ErrorState({ title = '  ', message, onRetry }: { title?: string; message: string; onRetry?: () => void }) {
  return (
    <div className="state-block" role="alert">
      <AlertTriangle size={22} aria-hidden="true" />
      <strong>{title}</strong>
      <p className="muted">{message}</p>
      {onRetry && <button type="button" className="btn sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Notice({ children, tone = 'info' }: { children: ReactNode; tone?: Tone | 'warning' }) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}

export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close dialog"><X size={18} /></button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function Toaster({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  useEffect(() => {
    const timers = toasts.map((toast) => window.setTimeout(() => dismiss(toast.id), 5000));
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [toasts, dismiss]);

  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.tone}`}>{toast.message}</div>
      ))}
    </div>
  );
}
