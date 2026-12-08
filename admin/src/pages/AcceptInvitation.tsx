import { useEffect, useState } from 'react';
import { adminApi, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ADMIN_BASE } from '../lib/router';
import { authCallbackError } from '../lib/supabase';
import { LoadingState, Notice } from '../components/ui';

type InviteState = 'loading' | 'success' | 'error';

export function AcceptInvitation() {
  const auth = useAuth();
  const [state, setState] = useState<InviteState>('loading');
  const [message, setMessage] = useState('Verifying your invitation…');

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('invite');
    if (!token) {
      setState('error');
      setMessage('This invitation link is missing its token. Request a new invitation from the owner.');
      return;
    }

    if (auth.status === 'loading') return;
    if (auth.status === 'signedOut') {
      // A rejected Supabase Auth redirect never establishes a session, so the
      // reason has to come from the callback URL. Without one, the most likely
      // cause is a link opened without its tokens.
      setState('error');
      setMessage(
        authCallbackError()
          || 'This invitation link could not be verified. Request a new invitation from the owner and open it promptly.',
      );
      return;
    }

    // Signed in with no profile yet: the session is valid but the server has
    // not created the administrator row. That is the expected state here; the
    // server still verifies the session, the invitation and the email match.

    let cancelled = false;
    void (async () => {
      try {
        const result = await adminApi.invitations.accept(token);
        if (cancelled) return;
        setState('success');
        setMessage(`Administrator access confirmed as ${result.profile?.email || 'your account'}. Opening the dashboard…`);
        window.setTimeout(() => window.location.assign(ADMIN_BASE), 1200);
      } catch (error) {
        if (cancelled) return;
        setState('error');
        setMessage(
          error instanceof ApiError || error instanceof Error
            ? error.message
            : 'Unable to accept this invitation.',
        );
      }
    })();

    return () => { cancelled = true; };
  }, [auth.status]);

  return (
    <div className="login">
      <section className="login-brand">
        <span className="logo lg">Y</span>
        <h2>Secure administrator invitation</h2>
        <p>Yehonam store management</p>
      </section>
      <section className="login-panel">
        <div className="login-form">
          <p className="eyebrow">Invitation</p>
          <h1>Accept access</h1>
          {state === 'loading' ? (
            <LoadingState label={message} />
          ) : (
            <Notice tone={state === 'success' ? 'success' : 'error'}>{message}</Notice>
          )}
          {state === 'error' && (
            <p className="small muted">
              Invitations are issued only by the platform owner. They expire 15 minutes after they are issued. Expired,
              revoked and reused links cannot be accepted. If your link expired, ask the administrator to send a new
              invitation.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
