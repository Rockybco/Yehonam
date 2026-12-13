import type {
  AdminProfile,
  Administrator,
  AdminInvitation,
  Category,
  FulfilmentStatus,
  InventoryMovement,
  Order,
  OwnershipTransfer,
  Product,
  StoreSettings,
} from '../data/types';
import { getAccessToken } from './supabase';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');

  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const token = await getAccessToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(`/api/admin/${path}`, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const body = payload as { error?: string; message?: string } | null;
    throw new ApiError(body?.error || body?.message || `Request failed (${response.status})`, response.status);
  }

  return payload as T;
}

const jsonBody = (value: unknown): string => JSON.stringify(value);

export type AdminSession = {
  authenticated: boolean;
  profile: AdminProfile | null;
  configured: boolean;
};

export type InventoryAdjustment = {
  productId: string;
  change: number;
  reason: string;
  movementType?: 'manual_adjustment' | 'correction';
};

export type ProductImageSignature = {
  path: string;
  token: string;
  signedUrl: string;
  publicUrl: string;
};

export const adminApi = {
  session: () => request<AdminSession>('session'),

  products: {
    list: () => request<Product[]>('products'),
    create: (product: Product) => request<Product>('products', { method: 'POST', body: jsonBody(product) }),
    update: (product: Product) => request<Product>('products', { method: 'PATCH', body: jsonBody(product) }),
    archive: (id: string) => request<Product>('products', { method: 'DELETE', body: jsonBody({ id }) }),
  },

  categories: {
    list: () => request<Category[]>('categories'),
    create: (category: Category) => request<Category>('categories', { method: 'POST', body: jsonBody(category) }),
    update: (category: Category) => request<Category>('categories', { method: 'PATCH', body: jsonBody(category) }),
    remove: (id: string) => request<{ id: string }>('categories', { method: 'DELETE', body: jsonBody({ id }) }),
  },

  orders: {
    list: () => request<Order[]>('orders'),
    setFulfilment: (id: string, status: FulfilmentStatus) =>
      request<Order>('orders', { method: 'PATCH', body: jsonBody({ id, fulfilmentStatus: status }) }),
  },

  inventory: {
    adjust: (adjustment: InventoryAdjustment) =>
      request<{ quantityOnHand: number }>('inventory', { method: 'POST', body: jsonBody(adjustment) }),
    movements: (productId?: string) =>
      request<InventoryMovement[]>(`inventory-movements${productId ? `?productId=${encodeURIComponent(productId)}` : ''}`),
  },

    statements: {
    send: (payload: { start: string; end: string; email: string }) =>
      request<{ sent: boolean; to: string; orders: number }>('statements', {
        method: 'POST',
        body: jsonBody(payload),
      }),
  },
  
  settings: {
    get: () => request<StoreSettings>('settings'),
    update: (settings: StoreSettings) => request<StoreSettings>('settings', { method: 'PATCH', body: jsonBody(settings) }),
  },

  profile: {
    updateUsername: (username: string) =>
      request<AdminProfile>('profile', { method: 'PATCH', body: jsonBody({ username }) }),
  },

  administrators: {
    list: () => request<Administrator[]>('administrators'),
    revoke: (userId: string) =>
      request<{ userId: string; active: boolean }>('administrators', {
        method: 'DELETE',
        body: jsonBody({ userId }),
      }),
  },

  invitations: {
    list: () => request<AdminInvitation[]>('invitations'),
    invite: (email: string) =>
      request<AdminInvitation>('invitations', {
        method: 'POST',
        body: jsonBody({ email }),
      }),
    revoke: (id: string) =>
      request<AdminInvitation>('invitations', {
        method: 'PATCH',
        body: jsonBody({ id }),
      }),
    accept: (token: string) =>
      request<AdminSession>('invitations/accept', {
        method: 'POST',
        body: jsonBody({ token }),
      }),
  },

  ownership: {
    history: () => request<OwnershipTransfer[]>('ownership'),
    transfer: (input: { userId: string; keepPreviousOwner: boolean }) =>
      request<{ fromUserId: string; toUserId: string; previousOwnerActive: boolean }>('ownership', {
        method: 'POST',
        body: jsonBody({ ...input, confirmation: 'TRANSFER OWNERSHIP' }),
      }),
  },

  async uploadProductImage(productId: string, file: File): Promise<string> {
    const signature = await request<ProductImageSignature>('product-image', {
      method: 'POST',
      body: jsonBody({
        productId,
        fileName: file.name,
        contentType: file.type,
        contentLength: file.size,
      }),
    });

    const upload = await fetch(signature.signedUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type, 'x-upsert': 'true' },
      body: file,
    });

    if (!upload.ok) {
      throw new ApiError('Image upload failed.', upload.status);
    }

    return signature.publicUrl;
  },
};
