import { useState, type FormEvent, type ReactNode } from 'react';
import { Archive, Pencil, Plus, Search } from 'lucide-react';
import type { Category, Product, ProductStatus } from '../data/types';
import { Badge, EmptyState, Modal, Notice, Thumb } from '../components/ui';
import { STOCK_LABEL, STOCK_TONE, formatDate, money, stockState } from '../utils';
import { adminApi } from '../lib/api';

type Availability = 'all' | 'in' | 'low' | 'out' | 'hidden' | 'archived';
const STATUS_TONE: Record<ProductStatus, string> = { Active: 'success', Hidden: 'info', Archived: 'muted' };

type Props = {
  products: Product[];
  categories: Category[];
  busy: boolean;
  onNew: () => void;
  onEdit: (product: Product) => void;
  onArchive: (product: Product) => Promise<boolean>;
};

export function Products({ products, categories, busy, onNew, onEdit, onArchive }: Props) {
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState('all');
  const [availability, setAvailability] = useState<Availability>('all');
  const [archiving, setArchiving] = useState<Product | null>(null);

  const rows = products.filter((product) => {
    if (!product.name.toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (categoryId !== 'all' && product.categoryId !== categoryId) return false;
    if (availability === 'hidden') return product.status === 'Hidden';
    if (availability === 'archived') return product.status === 'Archived';
    if (availability === 'all') return true;
    return product.status === 'Active' && stockState(product) === availability;
  });

  return (
    <>
      <section className="card section">
        <div className="toolbar section-head">
          <div className="input-wrap search">
            <Search size={16} />
            <input aria-label="Search products" placeholder="Search products" value={query} onChange={(event) => setQuery(event.target.value)} />
          </div>
          <select className="filter" aria-label="Filter by category" value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
            <option value="all">All categories</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
          <select className="filter" aria-label="Filter by availability" value={availability} onChange={(event) => setAvailability(event.target.value as Availability)}>
            <option value="all">All products</option>
            <option value="in">In stock</option>
            <option value="low">Low stock</option>
            <option value="out">Out of stock</option>
            <option value="hidden">Hidden</option>
            <option value="archived">Archived</option>
          </select>
          <button type="button" className="btn primary push" onClick={onNew}><Plus size={16} />Add product</button>
        </div>

        {rows.length === 0 ? (
          <EmptyState title="No matching products" text="Try a different search or clear the filters." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th><th>Category</th><th className="num">Price</th><th className="num">Stock</th>
                  <th>Status</th><th>Updated</th><th><span className="sr">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((product) => {
                  const state = stockState(product);
                  return (
                    <tr key={product.id}>
                      <td>
                        <div className="cell-main">
                          <Thumb name={product.name} />
                          <div>
                            <strong>{product.name}</strong>
                            <small className="muted"> {product.id}</small>
                            {product.featured && <small className="muted"> · Featured</small>}
                          </div>
                        </div>
                      </td>
                      <td>{categories.find((category) => category.id === product.categoryId)?.name ?? 'Uncategorised'}</td>
                      <td className="num">
                        {product.price > 0 ? money(product.price) : 'No usable price'}
                        {product.defaultPriceId && <small className="muted"> {product.defaultPriceId}</small>}
                      </td>
                      <td className="num">
                        {product.stock} <Badge tone={STOCK_TONE[state]}>{STOCK_LABEL[state]}</Badge>
                      </td>
                      <td><Badge tone={STATUS_TONE[product.status]}>{product.status}</Badge></td>
                      <td className="muted">{formatDate(product.updatedAt)}</td>
                      <td>
                        <div className="row-actions">
                          {product.status !== 'Archived' && (
                            <>
                              <button type="button" className="icon-btn" aria-label={`Edit ${product.name}`} onClick={() => onEdit(product)}><Pencil size={15} /></button>
                              <button type="button" className="icon-btn" aria-label={`Archive ${product.name}`} onClick={() => setArchiving(product)} disabled={busy}><Archive size={15} /></button>
                            </>
                          )}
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

      {archiving && (
        <Modal
          title="Archive product?"
          onClose={() => setArchiving(null)}
          footer={
            <>
              <button type="button" className="btn ghost" onClick={() => setArchiving(null)}>Cancel</button>
              <button type="button" className="btn danger" disabled={busy} onClick={() => { void onArchive(archiving).then((archived) => { if (archived) setArchiving(null); }); }}>Archive product</button>
            </>
          }
        >
          <Notice tone="warning">This archives the Stripe product. It is not a permanent deletion and can be reviewed in Stripe.</Notice>
          <p>{archiving.name} will be removed from the storefront. Existing orders and historical prices remain unchanged.</p>
        </Modal>
      )}
    </>
  );
}

type Draft = {
  name: string;
  description: string;
  categoryId: string;
  price: string;
  stock: string;
  lowStockThreshold: string;
  status: 'Active' | 'Hidden';
  featured: boolean;
  displayOrder: string;
  imageUrl: string;
};
type Errors = Partial<Record<keyof Draft | 'form', string>>;

function Field({ label, error, wide, children }: { label: string; error?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`field${wide ? ' wide' : ''}`}>
      <span>{label}</span>
      {children}
      {error && <small className="error" role="alert">{error}</small>}
    </label>
  );
}

export function ProductForm({ product, categories, onSave, onClose }: {
  product: Product | null;
  categories: Category[];
  onSave: (product: Product) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Draft>({
    name: product?.name ?? '',
    description: product?.description ?? '',
    categoryId: product?.categoryId ?? categories[0]?.id ?? '',
    price: product ? (product.price / 100).toFixed(2) : '',
    stock: product ? String(product.stock) : '0',
    lowStockThreshold: product ? String(product.lowStockThreshold) : '5',
    status: product?.status === 'Hidden' ? 'Hidden' : 'Active',
    featured: product?.featured ?? false,
    displayOrder: String(product?.displayOrder ?? 999),
    imageUrl: product?.imageUrl ?? '',
  });
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((previous) => ({ ...previous, [key]: value }));

  const upload = async (file: File | undefined) => {
    if (!file || !product) return;
    if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) {
      setErrors((previous) => ({ ...previous, form: 'Choose an image up to 5 MB.' }));
      return;
    }
    setUploading(true);
    try {
      const url = await adminApi.uploadProductImage(product.id, file);
      set('imageUrl', url);
    } catch (error) {
      setErrors((previous) => ({ ...previous, form: error instanceof Error ? error.message : 'Image upload failed.' }));
    } finally {
      setUploading(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Errors = {};
    if (draft.name.trim().length < 3) found.name = 'Use at least 3 characters.';
    if (!draft.categoryId) found.categoryId = 'Choose a category.';
    const priceCents = Math.round(Number(draft.price) * 100);
    if (!Number.isFinite(priceCents) || priceCents <= 0) found.price = 'Enter a price above zero.';
    if (!/^\d+$/.test(draft.stock)) found.stock = 'Enter a whole number, 0 or more.';
    if (!/^\d+$/.test(draft.lowStockThreshold)) found.lowStockThreshold = 'Enter a whole number, 0 or more.';
    if (!/^\d+$/.test(draft.displayOrder)) found.displayOrder = 'Enter a whole number, 0 or more.';
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setBusy(true);
    try {
      await onSave({
        id: product?.id ?? '',
        name: draft.name.trim(),
        description: draft.description.trim(),
        categoryId: draft.categoryId,
        price: priceCents,
        defaultPriceId: product?.defaultPriceId ?? null,
        imageUrl: draft.imageUrl.trim() || null,
        stock: Number(draft.stock),
        lowStockThreshold: Number(draft.lowStockThreshold),
        status: draft.status,
        featured: draft.featured,
        displayOrder: Number(draft.displayOrder),
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      setErrors({ form: error instanceof Error ? error.message : 'Unable to save product.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={product ? 'Edit product' : 'Add product'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" form="product-form" className="btn primary" disabled={busy}>{busy ? 'Saving…' : product ? 'Save changes' : 'Add product'}</button>
        </>
      }
    >
      <form id="product-form" className="form-grid" onSubmit={submit} noValidate>
        <Field label="Product name" error={errors.name} wide>
          <input value={draft.name} onChange={(event) => set('name', event.target.value)} />
        </Field>
        <Field label="Category" error={errors.categoryId}>
          <select value={draft.categoryId} onChange={(event) => set('categoryId', event.target.value)}>
            <option value="">Choose a category</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </Field>
        <Field label="Visibility">
          <select value={draft.status} onChange={(event) => set('status', event.target.value as Draft['status'])}>
            <option value="Active">Active (shown in store)</option>
            <option value="Hidden">Hidden</option>
          </select>
        </Field>
        <Field label="Description" wide>
          <textarea value={draft.description} onChange={(event) => set('description', event.target.value)} />
        </Field>
        <Field label="Price (USD, one-time)" error={errors.price}>
          <input type="number" min="0.01" step="0.01" value={draft.price} onChange={(event) => set('price', event.target.value)} />
        </Field>
        <Field label="Stock quantity" error={errors.stock}>
          <input type="number" min="0" step="1" value={draft.stock} onChange={(event) => set('stock', event.target.value)} />
        </Field>
        <Field label="Low-stock threshold" error={errors.lowStockThreshold}>
          <input type="number" min="0" step="1" value={draft.lowStockThreshold} onChange={(event) => set('lowStockThreshold', event.target.value)} />
        </Field>
        <Field label="Display order" error={errors.displayOrder}>
          <input type="number" min="0" step="1" value={draft.displayOrder} onChange={(event) => set('displayOrder', event.target.value)} />
        </Field>
        <Field label="Product image URL" wide>
          <input value={draft.imageUrl} onChange={(event) => set('imageUrl', event.target.value)} placeholder="https://…" />
        </Field>
        <div className="wide">
          <label className="btn sm" aria-disabled={!product || uploading}>
            {uploading ? 'Uploading…' : 'Upload image'}
            <input className="sr" type="file" accept="image/*" disabled={!product || uploading} onChange={(event) => void upload(event.target.files?.[0])} />
          </label>
          {!product && <p className="muted small">Save a new product before uploading its image.</p>}
        </div>
        <label className="check wide">
          <input type="checkbox" checked={draft.featured} onChange={(event) => set('featured', event.target.checked)} />
          Feature this product
        </label>
        {errors.form && <p className="wide error" role="alert">{errors.form}</p>}
        {product && <p className="wide muted small">Stripe product: {product.id} · Changes are applied through Stripe, never from the browser.</p>}
      </form>
    </Modal>
  );
}
