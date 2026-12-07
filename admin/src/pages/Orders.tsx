import { useState } from 'react';
import { Eye } from 'lucide-react';
import type { FulfilmentStatus, Order, PaymentStatus, Product } from '../data/types';
import { FULFILMENT_STEPS } from '../data/types';
import { Badge, EmptyState, Modal, Notice } from '../components/ui';
import { FULFILMENT_TONE, PAYMENT_TONE, formatDate, money, orderTotal } from '../utils';

const PAYMENTS: PaymentStatus[] = ['Paid', 'Pending', 'Failed', 'Refunded'];
const FULFILMENTS: FulfilmentStatus[] = ['Processing', 'Shipped', 'Delivered', 'Cancelled'];

type Props = {
  orders: Order[];
  products: Product[];
  busy: boolean;
  onStatusChange: (id: string, status: FulfilmentStatus) => Promise<void>;
};

export function Orders({ orders, products, busy, onStatusChange }: Props) {
  const [query, setQuery] = useState('');
  const [payment, setPayment] = useState<PaymentStatus | 'all'>('all');
  const [fulfilment, setFulfilment] = useState<FulfilmentStatus | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const rows = orders.filter((order) =>
    (order.id.toLowerCase().includes(q) || order.customer.toLowerCase().includes(q) || order.email.toLowerCase().includes(q)) &&
    (payment === 'all' || order.payment === payment) &&
    (fulfilment === 'all' || order.fulfilment === fulfilment),
  );
  const selected = orders.find((order) => order.id === selectedId);

  return (
    <>
      <section className="card section">
        <div className="toolbar section-head">
          <div className="input-wrap search">
            <input aria-label="Search orders" placeholder="Search by order, name or email" value={query} onChange={(event) => setQuery(event.target.value)} />
          </div>
          <select className="filter" aria-label="Filter by payment" value={payment} onChange={(event) => setPayment(event.target.value as PaymentStatus | 'all')}>
            <option value="all">All payments</option>
            {PAYMENTS.map((status) => <option key={status}>{status}</option>)}
          </select>
          <select className="filter" aria-label="Filter by fulfilment" value={fulfilment} onChange={(event) => setFulfilment(event.target.value as FulfilmentStatus | 'all')}>
            <option value="all">All fulfilment</option>
            {FULFILMENTS.map((status) => <option key={status}>{status}</option>)}
          </select>
        </div>

        {rows.length === 0 ? (
          <EmptyState title="No orders found" text="Adjust the search or filters to see more orders." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order</th><th>Customer</th><th>Date</th><th className="num">Items</th>
                  <th className="num">Total</th><th>Payment</th><th>Fulfilment</th><th><span className="sr">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <strong>{order.id}</strong>
                      {order.inventoryShortfall ? <><br /><Badge tone="warning">Stock short by {order.inventoryShortfall}</Badge></> : null}
                    </td>
                    <td>{order.customer}<br /><small className="muted">{order.email}</small></td>
                    <td className="muted">{formatDate(order.date)}</td>
                    <td className="num">{order.lines.reduce((sum, line) => sum + line.quantity, 0)}</td>
                    <td className="num">{money(orderTotal(order))}</td>
                    <td><Badge tone={PAYMENT_TONE[order.payment]} dot>{order.payment}</Badge></td>
                    <td><Badge tone={FULFILMENT_TONE[order.fulfilment]}>{order.fulfilment}</Badge></td>
                    <td>
                      <div className="row-actions">
                        <button type="button" className="btn sm" onClick={() => setSelectedId(order.id)}><Eye size={14} />View</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selected && (
        <OrderDetail order={selected} products={products} busy={busy} onStatusChange={onStatusChange} onClose={() => setSelectedId(null)} />
      )}
    </>
  );
}

function OrderDetail({ order, products, busy, onStatusChange, onClose }: {
  order: Order;
  products: Product[];
  busy: boolean;
  onStatusChange: (id: string, status: FulfilmentStatus) => Promise<void>;
  onClose: () => void;
}) {
  const [next, setNext] = useState<FulfilmentStatus>(order.fulfilment);
  const [error, setError] = useState('');
  const step = FULFILMENT_STEPS.indexOf(order.fulfilment);
  const nameOf = (id: string) => products.find((product) => product.id === id)?.name || id;

  const update = async () => {
    setError('');
    try {
      await onStatusChange(order.id, next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to update fulfilment.');
    }
  };

  return (
    <Modal title={`Order ${order.id}`} onClose={onClose}>
      <div className="detail-grid">
        <section className="detail-section">
          <h3>Customer</h3>
          <dl className="kv">
            <dt>Name</dt><dd>{order.customer}</dd>
            <dt>Email</dt><dd>{order.email}</dd>
            <dt>Placed</dt><dd>{formatDate(order.date)}</dd>
          </dl>
        </section>
        <section className="detail-section">
          <h3>Shipping address</h3>
          <p>{order.address || 'No shipping address recorded.'}</p>
        </section>
        <section className="detail-section">
          <h3>Payment</h3>
          <p><Badge tone={PAYMENT_TONE[order.payment]} dot>{order.payment}</Badge></p>
          <p className="muted small">Payment status is set by verified Stripe events and cannot be edited here.</p>
          <p className="muted small">Checkout session: {order.id}</p>
          {order.paymentIntentId && <p className="muted small">Payment intent: {order.paymentIntentId}</p>}
          <p className="total">{money(orderTotal(order))}</p>
        </section>
        <section className="detail-section">
          <h3>Fulfilment</h3>
          <div className="toolbar">
            <select aria-label="Fulfilment status" value={next} onChange={(event) => setNext(event.target.value as FulfilmentStatus)}>
              {FULFILMENTS.map((status) => <option key={status}>{status}</option>)}
            </select>
            <button type="button" className="btn sm primary" disabled={busy || next === order.fulfilment} onClick={() => void update()}>Update</button>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <ol className="timeline">
            {FULFILMENT_STEPS.map((status, index) => {
              const className = order.fulfilment === 'Cancelled' ? '' : index < step ? 'done' : index === step ? 'current' : '';
              return <li key={status} className={className}><span className="dot" />{status}</li>;
            })}
          </ol>
          {order.fulfilment === 'Cancelled' && <p className="error">This order was cancelled.</p>}
        </section>
      </div>

      {order.inventoryShortfall ? (
        <Notice tone="warning">
          This order sold {order.inventoryShortfall} more {order.inventoryShortfall === 1 ? 'unit' : 'units'} than were in stock, so stock was set to zero.
          Restock and ship, offer a backorder, or refund the difference in Stripe.
        </Notice>
      ) : null}

      <section className="detail-section mt">
        <h3>Items</h3>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Line total</th></tr></thead>
            <tbody>
              {order.lines.map((line) => (
                <tr key={`${line.productId}-${line.name}`}>
                  <td>{line.name || nameOf(line.productId)}</td>
                  <td className="num">{line.quantity}</td>
                  <td className="num">{money(line.unitPrice)}</td>
                  <td className="num">{money(line.quantity * line.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Modal>
  );
}
