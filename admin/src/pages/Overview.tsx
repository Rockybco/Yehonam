import { useState } from 'react';
import { CheckCircle2, Clock, Package, Plus, ShoppingBag, Wallet, Warehouse } from 'lucide-react';
import type { AdminProfile, Order, Product } from '../data/types';
import type { Page } from '../components/Shell';
import { Badge, EmptyState, ErrorState, LoadingState, StatCard } from '../components/ui';
import { FULFILMENT_TONE, PAYMENT_TONE, STOCK_LABEL, STOCK_TONE, formatDate, money, orderTotal, stockState } from '../utils';

type Props = {
  profile: AdminProfile | null;
  products: Product[];
  orders: Order[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNavigate: (page: Page) => void;
  onAddProduct: () => void;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function revenueSeries(orders: Order[], days: number): number[] {
  const values = Array.from({ length: days }, () => 0);
  const start = Date.now() - days * DAY_MS;
  for (const order of orders) {
    if (order.payment !== 'Paid') continue;
    const timestamp = new Date(order.date).getTime();
    if (!Number.isFinite(timestamp) || timestamp < start) continue;
    const index = Math.min(days - 1, Math.floor((timestamp - start) / DAY_MS));
    values[index] += orderTotal(order);
  }
  return values;
}

export function Overview({ profile, products, orders, loading, error, onRetry, onNavigate, onAddProduct }: Props) {
  const [period, setPeriod] = useState<7 | 30 | 90>(30);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const dateLabel = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const name = profile?.username || profile?.email?.split('@')[0] || 'there';

  const live = products.filter((product) => product.status !== 'Archived');
  const revenue = orders.filter((order) => order.payment === 'Paid').reduce((sum, order) => sum + orderTotal(order), 0);
  const alerts = live.filter((product) => product.status === 'Active' && stockState(product) !== 'in');
  const recent = [...orders].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);

  const values = revenueSeries(orders, period);
  const maximum = Math.max(...values, 1);
  const barWidth = 600 / values.length;

  return (
    <>
      <div className="welcome">
        <div>
          <h1>{greeting}, {name}!</h1>
          <p className="muted">Here's what's happening with your store today.</p>
        </div>
        <span className="muted">{dateLabel}</span>
      </div>

      {error && <ErrorState message={error} onRetry={onRetry} />}
      {loading ? <LoadingState label="Loading store overview" /> : (
        <>
          <div className="grid-stats">
            <StatCard label="Total products" value={live.length} icon={<Package size={18} />} />
            <StatCard label="Active products" value={live.filter((product) => product.status === 'Active').length} icon={<CheckCircle2 size={18} />} />
            <StatCard label="Total orders" value={orders.length} icon={<ShoppingBag size={18} />} />
            <StatCard label="Pending orders" value={orders.filter((order) => order.fulfilment === 'Processing').length} icon={<Clock size={18} />} />
            <StatCard label="Sales revenue" value={money(revenue)} icon={<Wallet size={18} />} hint="From verified paid orders" />
          </div>

          <div className="two-col">
            <section className="card section">
              <div className="section-head">
                <h2>Sales</h2>
                <div className="seg" role="group" aria-label="Sales period">
                  {([7, 30, 90] as const).map((days) => (
                    <button key={days} type="button" aria-pressed={period === days} onClick={() => setPeriod(days)}>Last {days} days</button>
                  ))}
                </div>
              </div>
              <svg className="chart" viewBox="0 0 600 220" preserveAspectRatio="none" role="img" aria-label={`Verified paid order revenue for the last ${period} days`}>
                {values.map((value, index) => {
                  const height = (value / maximum) * 200;
                  return <rect key={index} className="bar" x={index * barWidth + barWidth * 0.15} y={220 - height} width={barWidth * 0.7} height={height} rx={2} />;
                })}
              </svg>
              <p className="muted small">Based on verified Stripe orders stored in Supabase.</p>
            </section>

            <section className="card section">
              <h2>Inventory alerts</h2>
              <div className="gap-top">
                {alerts.length === 0 ? (
                  <EmptyState title="All stocked up" text="No active products are low or out of stock." />
                ) : (
                  <ul className="list">
                    {alerts.map((product) => {
                      const state = stockState(product);
                      return (
                        <li key={product.id}>
                          <span>{product.name}</span>
                          <Badge tone={STOCK_TONE[state]}>{STOCK_LABEL[state]}</Badge>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
              <h2 className="gap-top">Quick actions</h2>
              <div className="quick gap-top">
                <button type="button" className="btn primary" onClick={onAddProduct}><Plus size={16} />Add product</button>
                <button type="button" className="btn" onClick={() => onNavigate('orders')}><ShoppingBag size={16} />View orders</button>
                <button type="button" className="btn" onClick={() => onNavigate('inventory')}><Warehouse size={16} />Manage inventory</button>
              </div>
            </section>
          </div>

          <section className="card section">
            <div className="section-head">
              <h2>Recent orders</h2>
              <button type="button" className="btn sm" onClick={() => onNavigate('orders')}>View all</button>
            </div>
            {recent.length === 0 ? (
              <EmptyState title="No orders yet" text="Verified orders from Stripe will appear here." />
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>Order</th><th>Customer</th><th>Date</th><th className="num">Amount</th><th>Payment</th><th>Fulfilment</th></tr>
                  </thead>
                  <tbody>
                    {recent.map((order) => (
                      <tr key={order.id}>
                        <td><strong>{order.id}</strong></td>
                        <td>{order.customer}</td>
                        <td className="muted">{formatDate(order.date)}</td>
                        <td className="num">{money(orderTotal(order))}</td>
                        <td><Badge tone={PAYMENT_TONE[order.payment]} dot>{order.payment}</Badge></td>
                        <td><Badge tone={FULFILMENT_TONE[order.fulfilment]}>{order.fulfilment}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
