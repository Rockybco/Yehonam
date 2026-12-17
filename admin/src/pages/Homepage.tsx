import { useEffect, useState } from 'react';
import { getAccessToken } from '../lib/supabase';
import { Notice } from '../components/ui';

type Hero = { type: 'default' | 'image' | 'video'; url?: string };

async function call(body: unknown) {
  const token = await getAccessToken();
  const res = await fetch('/api/admin/homepage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Request failed.');
  return json;
}

export function Homepage({ onToast }: { onToast: (message: string, tone: 'success' | 'error') => void }) {
  const [hero, setHero] = useState<Hero>({ type: 'default' });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/site-settings').then((r) => r.json()).then((j) => setHero(j.hero)).catch(() => {});
  }, []);

  const save = async () => {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      const up = await call({ action: 'upload-url', fileName: file.name, contentType: file.type, contentLength: file.size });
      const put = await fetch(up.signedUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
      if (!put.ok) throw new Error('The file could not be uploaded.');
      const saved = await call({ action: 'save', type: up.type, url: up.publicUrl });
      setHero(saved.hero);
      setFile(null);
      onToast('Homepage updated.', 'success');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    setError('');
    setBusy(true);
    try {
      const out = await call({ action: 'reset' });
      setHero(out.hero);
      onToast('Homepage reset to the default poster.', 'success');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Reset failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" style={{ display: 'grid', gap: '20px' }}>
      <div style={{ display: 'grid', gap: '8px' }}>
        <h2>Homepage hero</h2>
        <p className="muted">Upload a JPG, PNG, WebP, MP4 or WebM up to 50 MB. The headline and buttons stay on top.</p>
      </div>
      <p className="muted">Current: {hero.type === 'default' ? 'Default poster' : hero.type}</p>
      <input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" disabled={busy}
        onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      {file && <p className="muted">Selected: {file.name}</p>}
      <div className="actions" style={{ gap: '12px' }}>
        <button type="button" className="btn primary" onClick={save} disabled={busy || !file}>Save</button>
        <button type="button" className="btn" onClick={reset} disabled={busy || hero.type === 'default'}>Reset to default</button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}