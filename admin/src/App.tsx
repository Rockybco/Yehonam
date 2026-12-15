import { useCallback, useEffect, useState } from 'react';
import { adminApi } from './lib/api';
import { useAuth } from './lib/auth';
import { ADMIN_BASE, authPath, dashboardPath, navigate, onRouteChange, readRoute, type AdminRoute } from './lib/router';
import type { Category, FulfilmentStatus, InventoryMovement, Order, Product } from './data/types';
import { PAGES, Shell, type Page } from './components/Shell';
import { LoadingState, Modal, Toaster, type Toast, type Tone } from './components/ui';
import { AcceptInvitation } from './pages/AcceptInvitation';
import { ForgotPassword } from './pages/ForgotPassword';
import { Login } from './pages/Login';
import { ResetPassword } from './pages/ResetPassword';
import { Administrators } from './pages/Administrators';
import { Overview } from './pages/Overview';
import { ProductForm, Products } from './pages/Products';
import { Orders } from './pages/Orders';
import { Inventory } from './pages/Inventory';
import { Statements } from './pages/Statements';
import { useIdleTimeout } from './lib/idle';

const emptyRoute = (): AdminRoute => readRoute();

export default function App() {
  const auth = useAuth();
  const idleWarning = useIdleTimeout(auth.status === 'signedIn', () => {
    void auth.signOut();
  });
  const [route, setRoute] = useState<AdminRoute>(emptyRoute);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [productEditor, setProductEditor] = useState<Product | 'new' | null>(null);

  useEffect(() => onRouteChange(() => setRoute(emptyRoute())), []);

  useEffect(() => {
    if (auth.status === 'signedOut' && route.kind === 'dashboard') {
      navigate(authPath('login'), { replace: true });
    }
    if (auth.status === 'signedIn' && route.kind === 'auth' && route.route === 'login') {
      navigate(ADMIN_BASE, { replace: true });
    }
  }, [auth.status, route]);

  useEffect(() => {
    if (
      auth.status === 'signedIn'
      && route.kind === 'dashboard'
      && route.page === 'administrators'
      && auth.profile?.role !== 'owner'
    ) {
      navigate(ADMIN_BASE, { replace: true });
    }
    // The accept-invite route may hold a valid Auth session before the server
    // has created the admin profile. Never let that transient state render the
    // dashboard; the server remains the authorization boundary.
    if (auth.status === 'signedIn' && route.kind === 'dashboard' && !auth.profile) {
      navigate(authPath('login'), { replace: true });
    }
  }, [auth.status, auth.profile, route]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [productsResult, categoriesResult, ordersResult, movementsResult] = await Promise.allSettled([
        adminApi.products.list(),
        adminApi.categories.list(),
        adminApi.orders.list(),
        adminApi.inventory.movements(),
      ]);

      // Dashboard sections load independently. A failure in one endpoint must
      // not erase data that another endpoint returned successfully.
      if (productsResult.status === 'fulfilled') setProducts(productsResult.value);
      else setProducts([]);
      if (categoriesResult.status === 'fulfilled') setCategories(categoriesResult.value);
      else setCategories([]);
      if (ordersResult.status === 'fulfilled') setOrders(ordersResult.value);
      else setOrders([]);
      if (movementsResult.status === 'fulfilled') setMovements(movementsResult.value);
      else setMovements([]);

      const failure = [productsResult, categoriesResult, ordersResult, movementsResult]
        .find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failure) {
        setLoadError(failure.reason instanceof Error ? failure.reason.message : 'Unable to load dashboard data.');
      }
    } catch (error) {
      // Keep any data already applied if the loader itself fails unexpectedly.
      setLoadError(error instanceof Error ? error.message : 'Unable to load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (auth.status === 'signedIn') void loadData();
    else {
      setProducts([]);
      setCategories([]);
      setOrders([]);
      setMovements([]);
    }
  }, [auth.status, loadData]);

  const navigatePage = useCallback((page: Page) => {
    navigate(dashboardPath(page));
    setDrawerOpen(false);
  }, []);

  const notify = useCallback((message: string, tone: Tone = 'success') => {
    setToasts((current) => [...current, { id: Date.now() + Math.random(), message, tone }]);
  }, []);

  const dismiss = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);

  const runAction = useCallback(async (action: () => Promise<void>, success: string): Promise<boolean> => {
    setBusy(true);
    try {
      await action();
      notify(success);
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The operation failed.', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }, [notify]);

  // Create: the product is saved first, then the chosen image is uploaded to
  // its new ID and attached. Edit: saved as before.
  const saveProduct = async (product: Product, imageFile?: File) => {
    const isNew = !product.id;
    await runAction(async () => {
      let saved = isNew ? await adminApi.products.create(product) : await adminApi.products.update(product);

      if (isNew && imageFile) {
        try {
          const imageUrl = await adminApi.uploadProductImage(saved.id, imageFile);
          saved = await adminApi.products.update({ ...saved, imageUrl });
        } catch (error) {
          setProducts((current) => [saved, ...current]);
          setProductEditor(null);
          throw new Error(
            `Product created, but the image failed to upload: ${error instanceof Error ? error.message : 'unknown error'}. Edit the product to add it.`,
          );
        }
      }

      setProducts((current) => isNew ? [saved, ...current] : current.map((item) => (item.id === saved.id ? saved : item)));
      setProductEditor(null);
    }, isNew ? 'Product created.' : 'Product updated.');
  };

  const archiveProduct = async (product: Product) => runAction(async () => {
    const archived = await adminApi.products.archive(product.id);
    setProducts((current) => current.map((item) => (item.id === archived.id ? archived : item)));
  }, `${product.name} archived. Historical orders are unchanged.`);

  const adjustStock = async (id: string, change: number, reason: string) => runAction(async () => {
    await adminApi.inventory.adjust({ productId: id, change, reason });
    await loadData();
  }, 'Inventory adjusted and movement recorded.');

  const saveCategory = async (category: Category) => runAction(async () => {
    const saved = category.id ? await adminApi.categories.update(category) : await adminApi.categories.create(category);
    setCategories((current) => category.id
      ? current.map((item) => (item.id === saved.id ? saved : item))
      : [...current, saved]);
  }, 'Category saved.');

  const deleteCategory = async (id: string) => runAction(async () => {
    await adminApi.categories.remove(id);
    setCategories((current) => current.filter((item) => item.id !== id));
  }, 'Category deleted.');

  const updateFulfilment = async (id: string, status: FulfilmentStatus) => {
    await runAction(async () => {
      const updated = await adminApi.orders.setFulfilment(id, status);
      setOrders((current) => current.map((order) => (order.id === updated.id ? updated : order)));
    }, `Order marked as ${status.toLowerCase()}.`);
  };

  if (auth.status === 'loading') {
    return <div className="boot"><LoadingState label="Loading Yehonam Admin" /></div>;
  }

  if (route.kind === 'auth') {
    switch (route.route) {
      case 'accept-invite': return <AcceptInvitation />;
      case 'forgot-password': return <ForgotPassword />;
      case 'reset-password': return <ResetPassword />;
      case 'login':
      default:
        return <Login onAuthenticated={() => navigate(ADMIN_BASE, { replace: true })} />;
    }
  }

  if (auth.status !== 'signedIn' || (route.kind === 'dashboard' && !auth.profile)) {
    return <Login onAuthenticated={() => navigate(ADMIN_BASE, { replace: true })} />;
  }

  const page = route.page;
  const renderPage = () => {
    switch (page) {
      case 'products':
        return <Products products={products} categories={categories} busy={busy} onNew={() => setProductEditor('new')} onEdit={setProductEditor} onArchive={archiveProduct} />;
      case 'orders':
        return <Orders orders={orders} products={products} busy={busy} onStatusChange={updateFulfilment} />;
      case 'inventory':
        return <Inventory products={products} categories={categories} movements={movements} busy={busy} onAdjust={adjustStock} />;
      case 'administrators':
        return auth.profile?.role === 'owner'
          ? <Administrators onNotify={notify} />
          : <Overview profile={auth.profile} products={products} orders={orders} loading={loading} error={loadError} onRetry={() => void loadData()} onNavigate={navigatePage} onAddProduct={() => setProductEditor('new')} />;
      case 'statements':
        return <Statements onToast={notify} />;
      case 'overview':
      default:
        return <Overview profile={auth.profile} products={products} orders={orders} loading={loading} error={loadError} onRetry={() => void loadData()} onNavigate={navigatePage} onAddProduct={() => setProductEditor('new')} />;
    }
  };

  return (
    <>
      <Shell
        page={page}
        profile={auth.profile}
        onNavigate={navigatePage}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((current) => !current)}
        drawerOpen={drawerOpen}
        onOpenDrawer={() => setDrawerOpen(true)}
        onCloseDrawer={() => setDrawerOpen(false)}
        onLogout={() => setConfirmLogout(true)}
      >
        {loadError && page !== 'overview' && <p className="error" role="alert">{loadError} <button type="button" className="link-btn" onClick={() => void loadData()}>Retry</button></p>}
        {loading && page !== 'overview' ? <LoadingState label="Loading dashboard data" /> : renderPage()}
      </Shell>

      {productEditor && (
        <ProductForm
          key={productEditor === 'new' ? 'new' : productEditor.id}
          product={productEditor === 'new' ? null : productEditor}
          categories={categories}
          onSave={saveProduct}
          onClose={() => setProductEditor(null)}
        />
      )}

      {confirmLogout && (
        <Modal
          title="Log out?"
          onClose={() => setConfirmLogout(false)}
          footer={
            <>
              <button type="button" className="btn ghost" onClick={() => setConfirmLogout(false)}>Stay signed in</button>
              <button type="button" className="btn primary" onClick={() => { setConfirmLogout(false); void auth.signOut(); }}>Log out</button>
            </>
          }
        >
          <p>You will need to sign in again to manage the store.</p>
        </Modal>
      )}

      {idleWarning && <div className="notice notice-warning" role="status">You'll be signed out in 1 minute due to inactivity.</div>}
      <Toaster toasts={toasts} dismiss={dismiss} />
    </>
  );
}