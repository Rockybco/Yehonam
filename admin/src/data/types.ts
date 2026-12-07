// Shared admin types. Stripe product IDs and Price IDs are always server-issued.
export type ProductStatus = 'Active' | 'Hidden' | 'Archived';
export type PaymentStatus = 'Paid' | 'Pending' | 'Failed' | 'Refunded';
export type FulfilmentStatus = 'Processing' | 'Shipped' | 'Delivered' | 'Cancelled';

export type Category = {
  id: string;
  name: string;
  slug: string;
  description: string;
  active: boolean;
  displayOrder?: number;
};

export type Product = {
  /** Stripe product ID, for example prod_123. */
  id: string;
  name: string;
  description: string;
  categoryId: string | null;
  /** Default one-time USD price in cents. Zero means no usable price. */
  price: number;
  defaultPriceId: string | null;
  imageUrl: string | null;
  stock: number;
  lowStockThreshold: number;
  status: ProductStatus;
  featured: boolean;
  /** Catalogue sort position; lower values appear first. */
  displayOrder: number;
  updatedAt: string;
};

export type OrderLine = {
  productId: string;
  name: string;
  quantity: number;
  /** Unit price in cents, captured from the verified Stripe Checkout Session. */
  unitPrice: number;
  /** Units sold beyond available stock for this line (0 when stock covered the sale). */
  inventoryShortfall?: number;
};

export type Order = {
  /** Stripe Checkout Session ID, for example cs_live_123. */
  id: string;
  customer: string;
  email: string;
  address: string;
  date: string;
  lines: OrderLine[];
  payment: PaymentStatus;
  fulfilment: FulfilmentStatus;
  paymentIntentId: string | null;
  currency: string;
  /** Amount actually charged in cents, after discounts. Null on older rows. */
  amountTotal?: number | null;
  amountDiscount?: number;
  /** Total units sold beyond available stock across the order's lines. */
  inventoryShortfall?: number;
};

export type MovementType = 'manual_adjustment' | 'payment_deduction' | 'refund_restock' | 'correction';

export type InventoryMovement = {
  id: string;
  productId: string;
  productName: string;
  previousQuantity: number;
  newQuantity: number;
  change: number;
  reason: string;
  movementType: MovementType;
  createdAt: string;
};

export type StoreSettings = {
  storeName: string;
  supportEmail: string;
  defaultLowStockThreshold: number;
};

export type AdminRole = 'owner' | 'admin';

export type AdminProfile = {
  userId: string;
  username: string;
  email: string;
  role: AdminRole;
  isOwner?: boolean;
};

export type Administrator = {
  userId: string;
  username: string;
  email: string;
  role: AdminRole;
  active: boolean;
  createdAt: string | null;
  updatedAt: string | null;
};

export type AdminInvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired' | 'failed';

export type AdminInvitation = {
  id: string;
  email: string;
  status: AdminInvitationStatus;
  expiresAt: string;
  invitedByEmail: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string | null;
};

export type OwnershipTransfer = {
  id: string;
  fromUserId: string;
  toUserId: string;
  fromEmail: string;
  toEmail: string;
  previousOwnerActive: boolean;
  note: string;
  createdAt: string | null;
};

export const FULFILMENT_STEPS: FulfilmentStatus[] = ['Processing', 'Shipped', 'Delivered'];
