import { useState, type FormEvent } from 'react';
import { adminApi, ApiError } from '../lib/api';
import { getAccessToken } from '../lib/supabase';
import { Notice } from '../components/ui';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function firstOfMonth(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

export function Statements({ onToast }: { onToast: (message: string, tone: 'success' | 'error') => void }) {
  const [start, setStart] = useState(firstOfMonth);
  const [end, setEnd] = useState(today);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const download = async () => {
    setError('');
    setBusy(true);
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/admin/statements?start=${start}&end=${end}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new ApiError(body.error || 'Unable to build the statement.', res.status);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `yehonam-statement-${start}-${end}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to build the statement.');
    } finally {
      setBusy(false);
    }
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await adminApi.statements.send({ start, end, email: email.trim() });
      onToast(`Statement sent to ${email.trim()}.`, 'success');
      setEmail('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to send the statement.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" style={{ display: 'grid', gap: '24px' }}>
      <div style={{ display: 'grid', gap: '8px' }}>
        <h2>Transaction statement</h2>
        <p className="muted">Verified paid and refunded orders for the period, in UTC dates.</p>
      </div>

      <div className="form-grid" style={{ gap: '20px' }}>
        <label>Start date<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label>End date<input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
      </div>

      <form onSubmit={send} className="form-grid" style={{ gap: '20px' }}>
        <label style={{ gridColumn: '1 / -1' }}>
          Send to email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <div className="actions" style={{ gridColumn: '1 / -1', gap: '12px' }}>
          <button type="submit" className="btn" disabled={busy || !email.trim()}>Send by email</button>
          <button type="button" className="btn primary" onClick={download} disabled={busy}>Download PDF</button>
        </div>
      </form>

      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}