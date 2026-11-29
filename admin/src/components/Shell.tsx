import type { ReactNode } from 'react';
import { Bell, LayoutDashboard, LogOut, Menu, Package, PanelLeftClose, PanelLeftOpen, ShoppingBag, Tags, Warehouse } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AdminProfile } from '../data/types';
import { initials } from '../utils';

export type Page = 'overview' | 'products' | 'categories' | 'orders' | 'inventory';

export const PAGES: { key: Page; label: string; icon: LucideIcon; text: string }[] = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard, text: "Here's what's happening with your store." },
  { key: 'products', label: 'Products', icon: Package, text: 'Manage your catalogue, pricing and visibility.' },
  { key: 'categories', label: 'Categories', icon: Tags, text: 'Organise how products are grouped in your store.' },
  { key: 'orders', label: 'Orders', icon: ShoppingBag, text: 'Track payments and fulfil customer orders.' },
  { key: 'inventory', label: 'Inventory', icon: Warehouse, text: 'Keep stock levels accurate and spot shortages early.' },
];

type ShellProps = {
  page: Page;
  profile: AdminProfile | null;
  onNavigate: (page: Page) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  drawerOpen: boolean;
  onOpenDrawer: () => void;
  onCloseDrawer: () => void;
  onLogout: () => void;
  children: ReactNode;
};

export function Shell({
  page,
  profile,
  onNavigate,
  collapsed,
  onToggleCollapsed,
  drawerOpen,
  onOpenDrawer,
  onCloseDrawer,
  onLogout,
  children,
}: ShellProps) {
  const current = PAGES.find((item) => item.key === page)!;
  const displayName = profile?.username || profile?.email || 'Administrator';

  return (
    <div className={`shell${collapsed ? ' is-collapsed' : ''}${drawerOpen ? ' drawer-open' : ''}`}>
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand">
          <span className="logo">Y</span>
          <div className="brand-text">
            <strong>Yehonam</strong>
            <small>STORE MANAGEMENT</small>
          </div>
        </div>
        <nav>
          {PAGES.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              className={`nav-item${key === page ? ' active' : ''}`}
              onClick={() => onNavigate(key)}
              aria-current={key === page ? 'page' : undefined}
              title={label}
            >
              <Icon size={18} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="admin">
            <span className="avatar">{initials(displayName)}</span>
            <div className="brand-text">
              <strong>{displayName}</strong>
              <small>{profile?.role === 'owner' ? 'Owner' : 'Administrator'}</small>
            </div>
          </div>
          <button type="button" className="nav-item" onClick={onLogout}>
            <LogOut size={18} />
            <span>Log out</span>
          </button>
        </div>
      </aside>

      {drawerOpen && <div className="scrim" onClick={onCloseDrawer} />}

      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" onClick={onOpenDrawer} aria-label="Open navigation"><Menu size={18} /></button>
          <button type="button" className="icon-btn collapse-btn" onClick={onToggleCollapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <div className="page-title">
            <p className="crumbs">Admin / {current.label}</p>
            <h1>{current.label}</h1>
            <p>{current.text}</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Notifications are not configured" title="Notifications are not configured" disabled><Bell size={18} /></button>
          <span className="avatar" aria-label={displayName}>{initials(displayName)}</span>
        </header>
        <main className="content">{children}</main>
        <footer className="footnote">Stripe is the source of truth for products and payments. YEHONAM SUDS · STORE ADMIN</footer>
      </div>
    </div>
  );
}
