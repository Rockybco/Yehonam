import type { FulfilmentStatus, Order, PaymentStatus, Product } from './data/types';

// Stripe stores monetary amounts in minor units (USD cents).
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export const money = (cents: number) => usd.format((Number(cents) || 0) / 100);

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(isDateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
}

// Prefer the amount Stripe actually charged (it includes promotion codes).
// Fall back to line prices only for rows that have no recorded total.
export const orderTotal = (order: Order) =>
  typeof order.amountTotal === 'number'
    ? order.amountTotal
    : order.lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  return parts.map((word) => word[0]).join('').toUpperCase() || 'YH';
}

export type StockState = 'in' | 'low' | 'out';

export const stockState = (product: Product): StockState => {
  if (product.stock <= 0) return 'out';
  if (product.stock <= product.lowStockThreshold) return 'low';
  return 'in';
};

export const STOCK_LABEL: Record<StockState, string> = { in: 'In stock', low: 'Low stock', out: 'Out of stock' };
export const STOCK_TONE: Record<StockState, string> = { in: 'success', low: 'warning', out: 'danger' };
export const PAYMENT_TONE: Record<PaymentStatus, string> = { Paid: 'success', Pending: 'warning', Failed: 'danger', Refunded: 'muted' };
export const FULFILMENT_TONE: Record<FulfilmentStatus, string> = { Processing: 'info', Shipped: 'accent', Delivered: 'success', Cancelled: 'muted' };
