import { useState, type FormEvent } from 'react';
import { Pencil, Plus, Power, Trash2 } from 'lucide-react';
import type { Category, Product } from '../data/types';
import { Badge, EmptyState, Modal } from '../components/ui';

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Mirrors the database backfill: "Hair Care" becomes "haircare".
function suggestSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

type Props = {
  categories: Category[];
  products: Product[];
  busy: boolean;
  onSave: (category: Category) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
};

export function Categories({ categories, products, busy, onSave, onDelete }: Props) {
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const [error, setError] = useState('');

  const countOf = (id: string) => products.filter((product) => product.categoryId === id && product.status !== 'Archived').length;
  const deleteCount = deleting ? countOf(deleting.id) : 0;

  const save = async (category: Category) => {
    setError('');
    const saved = await onSave(category);
    if (saved) setEditing(null);
  };

  const remove = async (id: string) => {
    setError('');
    const removed = await onDelete(id);
    if (removed) setDeleting(null);
  };

  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="toolbar end">
        <button type="button" className="btn primary" onClick={() => setEditing('new')}><Plus size={16} />Add category</button>
      </div>

      {categories.length === 0 ? (
        <EmptyState title="No categories yet" text="Create a category to group your products." />
      ) : (
        <div className="category-grid">
          {categories.map((category) => {
            const total = countOf(category.id);
            return (
              <article key={category.id} className="card cat-card">
                <div className="cell-main">
                  <h2>{category.name}</h2>
                  <Badge tone={category.active ? 'success' : 'muted'}>{category.active ? 'Active' : 'Inactive'}</Badge>
                </div>
                <p className="muted">Storefront key: <code>{category.slug}</code></p>
                <p>{category.description || 'No description provided.'}</p>
                <div className="cat-foot">
                  <span className="muted">{total} {total === 1 ? 'product' : 'products'}</span>
                  <div className="row-actions">
                    <button type="button" className="icon-btn" aria-label={`${category.active ? 'Deactivate' : 'Activate'} ${category.name}`} onClick={() => void save({ ...category, active: !category.active })} disabled={busy}><Power size={15} /></button>
                    <button type="button" className="icon-btn" aria-label={`Edit ${category.name}`} onClick={() => setEditing(category)}><Pencil size={15} /></button>
                    <button type="button" className="icon-btn" aria-label={`Delete ${category.name}`} onClick={() => setDeleting(category)}><Trash2 size={15} /></button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {deleting && (
        <Modal
          title="Delete category?"
          onClose={() => setDeleting(null)}
          footer={
            <>
              <button type="button" className="btn ghost" onClick={() => setDeleting(null)}>Cancel</button>
              <button type="button" className="btn danger" disabled={deleteCount > 0 || busy} onClick={() => void remove(deleting.id)}>Delete</button>
            </>
          }
        >
          {deleteCount > 0 ? (
            <p className="warn">{deleting.name} still has {deleteCount} {deleteCount === 1 ? 'product' : 'products'}. Move them to another category first.</p>
          ) : (
            <p>{deleting.name} will be removed. This cannot be undone.</p>
          )}
        </Modal>
      )}

      {editing && (
        <CategoryForm
          key={editing === 'new' ? 'new' : editing.id}
          category={editing === 'new' ? null : editing}
          categories={categories}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function CategoryForm({ category, categories, onSave, onClose }: {
  category: Category | null;
  categories: Category[];
  onSave: (category: Category) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(category?.name ?? '');
  const [slug, setSlug] = useState(category?.slug ?? '');
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState(category?.description ?? '');
  const [active, setActive] = useState(category?.active ?? true);
  const [error, setError] = useState('');

  const changeName = (value: string) => {
    setName(value);
    // While creating, the storefront key follows the name until the owner types one.
    if (!category && !slugTouched) setSlug(suggestSlug(value));
  };

  const changeSlug = (value: string) => {
    setSlugTouched(true);
    setSlug(value.toLowerCase().replace(/\s+/g, '-'));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    if (clean.length < 2) {
      setError('Category name needs at least 2 characters.');
      return;
    }
    if (categories.some((item) => item.id !== category?.id && item.name.toLowerCase() === clean.toLowerCase())) {
      setError('A category with this name already exists.');
      return;
    }

    // On edit the slug is locked, so the stored value is sent unchanged.
    const cleanSlug = category ? category.slug : slug.trim();
    if (!category) {
      if (!SLUG_RE.test(cleanSlug)) {
        setError('Storefront key may contain only lowercase letters and numbers, with optional hyphens. Example: haircare.');
        return;
      }
      if (categories.some((item) => item.slug === cleanSlug)) {
        setError('Another category already uses this storefront key.');
        return;
      }
    }

    await onSave({
      id: category?.id ?? '',
      name: clean,
      slug: cleanSlug,
      description: description.trim(),
      active,
      displayOrder: category?.displayOrder ?? 999,
    });
  };

  return (
    <Modal
      title={category ? 'Edit category' : 'Add category'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" form="category-form" className="btn primary">Save</button>
        </>
      }
    >
      <form id="category-form" className="form-grid" onSubmit={submit} noValidate>
        <label className="field wide">
          <span>Name</span>
          <input value={name} onChange={(event) => changeName(event.target.value)} />
        </label>
        <label className="field wide">
          <span>Storefront key</span>
          <input
            value={slug}
            onChange={(event) => changeSlug(event.target.value)}
            disabled={category !== null}
            aria-describedby="slug-hint"
          />
          <small id="slug-hint" className="muted">
            {category
              ? 'Locked after creation. The storefront uses this key in its links.'
              : 'Must match the storefront exactly, for example haircare. Cannot be changed later.'}
          </small>
        </label>
        <label className="field wide">
          <span>Description</span>
          <textarea value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
        <label className="check wide">
          <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />
          Show this category in the store
        </label>
        {error && <p className="wide error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}