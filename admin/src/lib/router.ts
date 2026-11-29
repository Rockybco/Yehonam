import { PAGES, type Page } from '../components/Shell';

export const ADMIN_BASE = '/admin';

export type AuthRoute = 'login' | 'forgot-password' | 'reset-password' | 'accept-invite';
export type AdminRoute = { kind: 'auth'; route: AuthRoute } | { kind: 'dashboard'; page: Page };

const AUTH_ROUTES: AuthRoute[] = ['login', 'forgot-password', 'reset-password', 'accept-invite'];

function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

export function readRoute(pathname: string = window.location.pathname): AdminRoute {
  const path = normalizePath(pathname);

  if (path === ADMIN_BASE || path === `${ADMIN_BASE}/index.html`) {
    return { kind: 'dashboard', page: 'overview' };
  }

  const segment = path.startsWith(`${ADMIN_BASE}/`) ? path.slice(ADMIN_BASE.length + 1) : '';
  const auth = AUTH_ROUTES.find((route) => route === segment);
  if (auth) return { kind: 'auth', route: auth };

  const page = PAGES.find((item) => item.key === segment)?.key;
  return { kind: 'dashboard', page: page ?? 'overview' };
}

export function dashboardPath(page: Page): string {
  return page === 'overview' ? ADMIN_BASE : `${ADMIN_BASE}/${page}`;
}

export function authPath(route: AuthRoute): string {
  return `${ADMIN_BASE}/${route}`;
}

export function navigate(path: string, options: { replace?: boolean } = {}): void {
  if (normalizePath(window.location.pathname) === normalizePath(path)) return;
  if (options.replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function onRouteChange(listener: () => void): () => void {
  window.addEventListener('popstate', listener);
  return () => window.removeEventListener('popstate', listener);
}
