import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { adminApi, ApiError } from '../lib/api';
import { getAccessToken } from '../lib/supabase';
import { Notice } from '../components/ui';

type MonthPoint = { month: string; net: number };
type ProductLine = { productId: string; name: string; net: number; share: number };
type Summary = { months: MonthPoint[]; breakdown: ProductLine[]; total: number };

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function firstOfMonth(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

function money(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function monthLabel(key: string): string {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
}

function LineChart({ points }: { points: MonthPoint[] }) {
  const width = 640;
  const height = 220;
  const pad = 36;
  const max = Math.max(1, ...points.map((p) => p.net));
  const step = points.length > 1 ? (width - pad * 2) / (points.length - 1) : 0;
  const coords = points.map((p, i) => ({
    x: pad + i * step,
    y: height - pad - ((height - pad * 2) * p.net) / max,
    ...p,
  }));
  const path = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x},${c.y}`).join(' ');

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label="Net revenue for the last six months">
      {[0, 0.5, 1].map((f) => (
        <line key={f} x1={pad} x2={width - pad} y1={pad + (height - pad * 2) * f} y2={pad + (height - pad * 2) * f}
          stroke="rgba(232, 184, 75, 0.15)" strokeDasharray="4 4" />
      ))}
      <path d={path} fill="none" stroke="#E8B84B" strokeWidth={3} strokeLinejoin="round" />
      {coords.map((c) => (
        <g key={c.month}>
          <circle cx={c.x} cy={c.y} r={5} fill="#F7DC86" />
          <text x={c.x} y={c.y - 12} textAnchor="middle" fill="#F7DC86" fontSize="12">{money(c.net)}</text>
          <text x={c.x} y={height - 10} textAnchor="middle" fill="#A9B1A7" fontSize="12">{monthLabel(c.month)}</text>
        </g>
      ))}
    </svg>
  );
}

export function Statements({ onToast }: { onToast: (message: string, tone: 'success' | 'error') => void }) {
  const [start, setStart] = useState(firstOfMonth);
  const [end, setEnd] = useState(today);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);

  const loadSummary = async () => {
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/admin/statements?view=summary&start=${start}&end=${end}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new ApiError(body.error || 'Unable to load the summary.', res.status);
      }
      setSummary(await res.json());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to load the summary.');
    }
  };

  useEffect(() => {
    void loadSummary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, end]);

  const totals = useMemo(() => {
    const charged = summary ? summary.total : 0;
    return { net: charged };
  }, [summary]);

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
    <div style={{ display: 'grid', gap: '24px' }}>
      <section className="card" style={{ display: 'grid', gap: '20px' }}>
        <div style={{ display: 'grid', gap: '8px' }}>
          <h2>Store overview</h2>
          <p className="muted">Verified paid and refunded orders for the period, in UTC dates.</p>
        </div>
        <div className="form-grid" style={{ gap: '20px' }}>
          <label>Start date<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label>End date<input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
      </section>

      {summary && (
        <section className="card" style={{ display: 'grid', gap: '20px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '16px' }}>
            <div className="stat"><div><p className="muted">Net revenue</p><strong style={{ color: '#E8B84B' }}>{money(totals.net)}</strong></div></div>
            <div className="stat"><div><p className="muted">Products sold</p><strong>{summary.breakdown.length}</strong></div></div>
          </div>
          <div>
            <p className="muted">Net revenue, last six months</p>
            <LineChart points={summary.months} />
          </div>
          <div style={{ display: 'grid', gap: '12px' }}>
            <h3>Breakdown by product</h3>
            {summary.breakdown.length === 0 && <p className="muted">No sales in this period.</p>}
            {summary.breakdown.map((p) => (
              <div key={p.productId} style={{ display: 'grid', gap: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{p.name}</span>
                  <span>{money(p.net)} · {(p.share * 100).toFixed(1)}%</span>
                </div>
                <div style={{ height: '6px', background: 'rgba(232, 184, 75, 0.15)', borderRadius: '3px' }}>
                  <div style={{ width: `${(p.share * 100).toFixed(1)}%`, height: '100%', background: '#E8B84B', borderRadius: '3px' }} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="card" style={{ display: 'grid', gap: '20px' }}>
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
    </div>
  );
}