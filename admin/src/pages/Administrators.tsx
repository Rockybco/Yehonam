import { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../lib/api';
import { ADMIN_BASE } from '../lib/router';
import type { Administrator, AdminInvitationStatus } from '../data/types';
import { Badge, ErrorState, LoadingState, Notice, type Tone } from '../components/ui';

type AdministratorsProps = {
  onNotify: (message: string, tone?: Tone) => void;
};

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function invitationTone(status: AdminInvitationStatus): string {
  if (status === 'accepted') return 'success';
  if (status === 'revoked' || status === 'expired' || status === 'failed') return 'danger';
  return 'warning';
}

export function Administrators({ onNotify }: AdministratorsProps) {
  const [administrators, setAdministrators] = useState<Administrator[]>([]);
  const [invitations, setInvitations] = useState<Awaited<ReturnType<typeof adminApi.invitations.list>>>([]);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof adminApi.ownership.history>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [expiryHours, setExpiryHours] = useState('72');
  const [transferUserId, setTransferUserId] = useState('');
  const [keepPreviousOwner, setKeepPreviousOwner] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextAdministrators, nextInvitations, nextHistory] = await Promise.all([
        adminApi.administrators.list(),
        adminApi.invitations.list(),
        adminApi.ownership.history(),
      ]);
      setAdministrators(nextAdministrators);
      setInvitations(nextInvitations);
      setHistory(nextHistory);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load administrator access.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = useCallback(async (action: () => Promise<void>, success: string): Promise<boolean> => {
    setBusy(true);
    try {
      await action();
      onNotify(success);
      return true;
    } catch (actionError) {
      onNotify(actionError instanceof Error ? actionError.message : 'The operation failed.', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }, [onNotify]);

  const sendInvitation = async () => {
    const address = email.trim();
    if (!address) {
      onNotify('Enter the email address for this invitation.', 'error');
      return;
    }

    const done = await run(async () => {
      await adminApi.invitations.invite(address, Number(expiryHours));
      setEmail('');
    }, 'Secure invitation sent through Supabase Auth.');

    if (done) await load();
  };

  const revokeAdministrator = async (administrator: Administrator) => {
    const done = await run(async () => {
      await adminApi.administrators.revoke(administrator.userId);
      if (transferUserId === administrator.userId) setTransferUserId('');
    }, `${administrator.email || administrator.username} can no longer access the dashboard.`);

    if (done) await load();
  };

  const revokeInvitation = async (id: string) => {
    const done = await run(async () => {
      await adminApi.invitations.revoke(id);
    }, 'Invitation revoked.');
    if (done) await load();
  };

  const transfer = async () => {
    if (!transferUserId || !confirmed) {
      onNotify('Select a recipient and explicitly confirm the transfer.', 'error');
      return;
    }

    const done = await run(async () => {
      await adminApi.ownership.transfer({
        userId: transferUserId,
        keepPreviousOwner,
      });
      setTransferUserId('');
      setConfirmed(false);
      setKeepPreviousOwner(false);
    }, 'Ownership transferred.');

    if (done) window.setTimeout(() => window.location.assign(ADMIN_BASE), 1000);
  };

  if (loading) return <LoadingState label="Loading administrator access" />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  const activeAdministrators = administrators.filter((administrator) => administrator.active);
  const owner = activeAdministrators.find((administrator) => administrator.role === 'owner');
  const transferCandidates = activeAdministrators.filter((administrator) => administrator.role === 'admin');

  return (
    <>
      <Notice tone="info">
        Only the owner can manage access. Public registration is disabled; every administrator must be invited by you.
      </Notice>

      <section className="card section">
        <div className="section-head">
          <h2>Current administrators</h2>
          <span className="muted small">{activeAdministrators.length} active</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Role</th>
                <th>Status</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {administrators.map((administrator) => (
                <tr key={administrator.userId}>
                  <td>
                    <strong>{administrator.username}</strong>
                    <div className="small muted">{administrator.email || 'Email unavailable'}</div>
                  </td>
                  <td>
                    <Badge tone={administrator.role === 'owner' ? 'accent' : 'info'} dot>
                      {administrator.role === 'owner' ? 'Owner' : 'Administrator'}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={administrator.active ? 'success' : 'muted'} dot>
                      {administrator.active ? 'Active' : 'Revoked'}
                    </Badge>
                  </td>
                  <td className="num">
                    <div className="row-actions">
                      {administrator.role === 'owner' && administrator.active ? (
                        <span className="small muted">Current owner</span>
                      ) : administrator.active ? (
                        <button
                          type="button"
                          className="btn sm danger"
                          disabled={busy}
                          onClick={() => void revokeAdministrator(administrator)}
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="small muted">No access</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card section">
        <div className="section-head"><h2>Invite an administrator</h2></div>
        <div className="form-grid">
          <label className="field">
            <span>Email address</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span>Invitation expires after</span>
            <select value={expiryHours} onChange={(event) => setExpiryHours(event.target.value)}>
              <option value="24">24 hours</option>
              <option value="72">72 hours</option>
              <option value="168">7 days</option>
            </select>
          </label>
        </div>
        <div className="toolbar end gap-top">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void sendInvitation()}>
            Send secure invitation
          </button>
        </div>
        <p className="small muted gap-top">
          Supabase Auth emails a secure, expiring link directly to the address. No public signup is enabled.
        </p>
      </section>

      <section className="card section">
        <div className="section-head"><h2>Invitation status</h2></div>
        {invitations.length === 0 ? (
          <p className="muted">No invitations have been issued.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Expires</th>
                  <th className="num">Actions</th>
                </tr>
              </thead>
              <tbody>
                {invitations.map((invitation) => (
                  <tr key={invitation.id}>
                    <td>{invitation.email}</td>
                    <td><Badge tone={invitationTone(invitation.status)} dot>{invitation.status}</Badge></td>
                    <td className="small muted">{formatDate(invitation.expiresAt)}</td>
                    <td className="num">
                      {invitation.status === 'pending' ? (
                        <button
                          type="button"
                          className="btn sm danger"
                          disabled={busy}
                          onClick={() => void revokeInvitation(invitation.id)}
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="small muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card section">
        <div className="section-head"><h2>Transfer ownership</h2></div>
        <Notice tone="warning">
          There is only one owner. Transferring ownership is permanent; revoke the former owner's access as part of the
          transfer unless you explicitly choose to keep it.
        </Notice>
        <div className="form-grid gap-top">
          <label className="field">
            <span>New owner</span>
            <select value={transferUserId} onChange={(event) => setTransferUserId(event.target.value)}>
              <option value="">Select an active administrator</option>
              {transferCandidates.map((administrator) => (
                <option key={administrator.userId} value={administrator.userId}>
                  {administrator.email || administrator.username}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span>Current owner</span>
            <p className="muted">{owner?.email || 'Unknown'}</p>
          </div>
        </div>
        <div className="check gap-top">
          <input
            id="keep-previous-owner"
            type="checkbox"
            checked={keepPreviousOwner}
            onChange={(event) => setKeepPreviousOwner(event.target.checked)}
          />
          <label htmlFor="keep-previous-owner">Keep the former owner as an administrator after the transfer</label>
        </div>
        <div className="check gap-top">
          <input
            id="confirm-transfer"
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <label htmlFor="confirm-transfer">I explicitly confirm this ownership transfer</label>
        </div>
        <div className="toolbar end gap-top">
          <button
            type="button"
            className="btn danger"
            disabled={busy || !transferUserId || !confirmed}
            onClick={() => void transfer()}
          >
            Transfer ownership
          </button>
        </div>
      </section>

      {history.length > 0 && (
        <section className="card section">
          <div className="section-head"><h2>Ownership history</h2></div>
          <ul className="timeline">
            {history.map((item) => (
              <li key={item.id} className="done">
                <span className="dot" />
                <span>
                  {item.fromEmail || 'Previous owner'} → {item.toEmail || 'New owner'} · {formatDate(item.createdAt)}
                  {item.previousOwnerActive ? ' · former owner retained' : ' · former owner removed'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
