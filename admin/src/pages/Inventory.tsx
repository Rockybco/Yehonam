import { useState, type FormEvent } from 'react';
import { AlertTriangle, Boxes, CheckCircle2, History, SlidersHorizontal, XCircle } from 'lucide-react';
import type { Category, InventoryMovement, Product } from '../data/types';
import { Badge, EmptyState, Modal, StatCard, Thumb } from '../components/ui';
import { STOCK_LABEL, STOCK_TONE, formatDateTime, stockState, type StockState } from '../utils';

type Props = {
  products: Product[];
  categories: Category[];
  movements: InventoryMovement[];
  busy: boolean;
  onAdjust: (id: string, change: number, reason: string) => Promise<boolean>;
};

export function Inventory({ products, categories, movements, busy, onAdjust }: Props) {
  const [target, setTarget] = useState<Product | null>(null);
  const live = products.filter((product) => product.status !== 'Archived');
  const count = (state: StockState) => live.filter((product) => stockState(product) === state).length;

  return (
    <>
      <div className="grid-stats">
        <StatCard label="Inventory items" value={live.length} icon={<Boxes size={18} />} />
        <StatCard label="In stock" value={count('in')} icon={<CheckCircle2 size={18} />} />
        <StatCard label="Low stock" value={count('low')} icon={<AlertTriangle size={18} />} />
        <StatCard label="Out of stock" value={count('out')} icon={<XCircle size={18} />} />
      </div>

      <section className="card section">
        {live.length === 0 ? (
          <EmptyState title="No inventory yet" text="Products you add will appear here with their stock levels." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th><th>Category</th><th className="num">Available</th>
                  <th className="num">Threshold</th><th>Status</th><th><span className="sr">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {live.map((product) => {
                  const state = stockState(product);
                  return (
                    <tr key={product.id}>
                      <td><div className="cell-main"><Thumb name={product.name} /><div><strong>{product.name}</strong><small className="muted"> {product.id}</small></div></div></td>
                      <td>{categories.find((category) => category.id === product.categoryId)?.name ?? 'Uncategorised'}</td>
                      <td className="num">{product.stock}</td>
                      <td className="num">{product.lowStockThreshold}</td>
                      <td><Badge tone={STOCK_TONE[state]}>{STOCK_LABEL[state]}</Badge></td>
                      <td>
                        <div className="row-actions">
                          <button type="button" className="btn sm" onClick={() => setTarget(product)}><SlidersHorizontal size={14} />Adjust</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card section">
        <div className="section-head">
          <h2><History size={17} /> Inventory movement history</h2>
        </div>
        {movements.length === 0 ? (
          <EmptyState title="No movements recorded" text="Stock adjustments and verified payment deductions will appear here." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Product</th><th>Type</th><th className="num">Previous</th><th className="num">Change</th><th className="num">New</th><th>Reason</th><th>When</th></tr>
              </thead>
              <tbody>
                {movements.map((movement) => (
                  <tr key={movement.id}>
                    <td>{movement.productName || movement.productId}</td>
                    <td>{movement.movementType.replaceAll('_', ' ')}</td>
                    <td className="num">{movement.previousQuantity}</td>
                    <td className="num">{movement.change > 0 ? `+${movement.change}` : movement.change}</td>
                    <td className="num">{movement.newQuantity}</td>
                    <td>{movement.reason}</td>
                    <td className="muted">{formatDateTime(movement.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {target && (
        <AdjustStock
          product={target}
          busy={busy}
          onSave={(change, reason) => onAdjust(target.id, change, reason)}
          onClose={() => setTarget(null)}
        />
      )}
    </>
  );
}

function AdjustStock({ product, busy, onSave, onClose }: {
  product: Product;
  busy: boolean;
  onSave: (change: number, reason: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [type, setType] = useState<'add' | 'remove'>('add');
  const [quantity, setQuantity] = useState('1');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const amount = Number(quantity);
  const change = type === 'add' ? amount : -amount;
  const next = product.stock + change;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^[1-9]\d*$/.test(quantity)) {
      setError('Enter a quantity of at least 1.');
      return;
    }
    if (reason.trim().length < 3) {
      setError('Add a short reason for this adjustment.');
      return;
    }
    if (next < 0) {
      setError(`Only ${product.stock} units can be removed.`);
      return;
    }
    try {
      const adjusted = await onSave(change, reason.trim());
      if (adjusted) onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to adjust stock.');
    }
  };

  return (
    <Modal
      title="Adjust stock"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" form="adjust-form" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save adjustment'}</button>
        </>
      }
    >
      <form id="adjust-form" className="form-grid" onSubmit={submit} noValidate>
        <div className="wide">
          <strong>{product.name}</strong>
          <p className="muted">Current quantity: {product.stock}</p>
        </div>
        <label className="field">
          <span>Adjustment type</span>
          <select value={type} onChange={(event) => setType(event.target.value as 'add' | 'remove')}>
            <option value="add">Add stock</option>
            <option value="remove">Remove stock</option>
          </select>
        </label>
        <label className="field">
          <span>Quantity</span>
          <input type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </label>
        <label className="field wide">
          <span>Reason</span>
          <input value={reason} placeholder="e.g. New delivery received" onChange={(event) => setReason(event.target.value)} />
        </label>
        <p className="wide muted">New quantity: <strong>{Number.isNaN(next) ? '—' : next}</strong></p>
        {error && <p className="wide error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
