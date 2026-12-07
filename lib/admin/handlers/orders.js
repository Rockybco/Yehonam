/**
 * /api/admin/orders — verified Stripe orders stored in Supabase.
 *
 * Payment status is written only by the verified webhook. This route may change
 * fulfilment status only; it never writes to Stripe or sends customer email.
 */

const {
  HttpError,
  adminHandler,
  databaseError,
  first,
  getAdminClient,
  safeString,
  sendJson,
} = require('../../admin-api');

const ORDER_ID_RE = /^cs_(test|live)_[A-Za-z0-9_]+$/;
const PAYMENT_STATUSES = ['Paid', 'Pending', 'Failed', 'Refunded'];
const FULFILMENT_STATUSES = ['Processing', 'Shipped', 'Delivered', 'Cancelled'];

function mapPayment(value) {
  return PAYMENT_STATUSES.includes(value) ? value : 'Pending';
}

function mapFulfilment(value) {
  return FULFILMENT_STATUSES.includes(value) ? value : 'Processing';
}

function mapOrder(row, lines = []) {
  return {
    id: row.id,
    customer: safeString(row.customer_name, 200, 'Unknown customer'),
    email: safeString(row.customer_email, 320),
    address: safeString(row.customer_address, 2000),
    date: row.placed_at || row.created_at || new Date(0).toISOString(),
    lines: lines.map((line) => ({
      productId: safeString(line.product_id, 100),
      name: safeString(line.name, 300, 'Item'),
      quantity: Number.isInteger(line.quantity) ? line.quantity : 0,
      unitPrice: Number.isInteger(line.unit_price) ? line.unit_price : 0,
      inventoryShortfall: Number.isInteger(line.inventory_shortfall) ? line.inventory_shortfall : 0,
    })),
    payment: mapPayment(row.payment_status),
    fulfilment: mapFulfilment(row.fulfilment_status),
    paymentIntentId: row.payment_intent_id || null,
    currency: safeString(row.currency, 10, 'usd').toLowerCase(),
    // Amount actually charged (after discounts), in cents. Line prices alone
    // overstate the total when a promotion code was used.
    amountTotal: Number.isInteger(row.amount_total) ? row.amount_total : null,
    amountDiscount: Number.isInteger(row.amount_discount) ? row.amount_discount : 0,
    // Units sold beyond available stock (two buyers of the last unit). The
    // owner decides whether to restock, backorder or refund.
    inventoryShortfall: lines.reduce(
      (sum, line) => sum + (Number.isInteger(line.inventory_shortfall) ? line.inventory_shortfall : 0),
      0,
    ),
  };
}

async function fetchOrders(supabase, id = null) {
  let orderQuery = supabase
    .from('orders')
    .select('id, customer_name, customer_email, customer_address, placed_at, created_at, payment_status, fulfilment_status, payment_intent_id, currency, amount_total, amount_discount')
    .order('placed_at', { ascending: false })
    .limit(200);

  if (id) orderQuery = orderQuery.eq('id', id);

  const orderResult = await orderQuery;
  if (orderResult.error) throw databaseError(orderResult.error);
  if (id && (!orderResult.data || orderResult.data.length === 0)) {
    throw new HttpError(404, 'Order not found.');
  }

  const ids = (orderResult.data || []).map((row) => row.id);
  let lines = [];
  if (ids.length > 0) {
    const lineResult = await supabase
      .from('order_lines')
      .select('order_id, product_id, name, quantity, unit_price, inventory_shortfall')
      .in('order_id', ids)
      .order('id', { ascending: true });

    if (lineResult.error) throw databaseError(lineResult.error);
    lines = lineResult.data || [];
  }

  const linesByOrder = new Map();
  for (const line of lines) {
    const list = linesByOrder.get(line.order_id) || [];
    list.push(line);
    linesByOrder.set(line.order_id, list);
  }

  return (orderResult.data || []).map((row) => mapOrder(row, linesByOrder.get(row.id) || []));
}

async function handle(req, res, { body, query, method }) {
  const supabase = getAdminClient();

  if (method === 'GET') {
    const requested = safeString(first(query.productId), 100);
    const orders = await fetchOrders(supabase);
    return sendJson(res, 200, requested ? orders.filter((order) => order.lines.some((line) => line.productId === requested)) : orders);
  }

  const id = safeString(first(query.id) || body.id, 100);
  if (!ORDER_ID_RE.test(id)) throw new HttpError(400, 'A valid Stripe Checkout Session id is required.');

  const status = safeString(body.fulfilmentStatus, 40);
  if (!FULFILMENT_STATUSES.includes(status)) {
    throw new HttpError(400, 'Choose a valid fulfilment status.');
  }

  const { data, error } = await supabase
    .from('orders')
    .update({ fulfilment_status: status, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('id')
    .maybeSingle();

  if (error) throw databaseError(error);
  if (!data) throw new HttpError(404, 'Order not found.');

  const [updated] = await fetchOrders(supabase, id);
  return sendJson(res, 200, updated);
}

module.exports = (req, res) => adminHandler(req, res, handle, ['GET', 'PATCH']);
