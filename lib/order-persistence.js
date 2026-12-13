/**
 * YEHONAM SUDS — VERIFIED STRIPE ORDER PERSISTENCE
 *
 * Orders are written only from a paid Checkout Session delivered by Stripe's
 * webhook. The Checkout Session ID is the orders primary key, so it is also the
 * unique idempotency key: repeated webhook deliveries call the same database
 * function and never create a second order or duplicate order lines.
 *
 * Stock is deducted inside the same database function (migration 0011), in the
 * same transaction as the order insert, and only when the order row is new.
 * Duplicate deliveries therefore never deduct twice. A sale beyond available
 * stock floors stock at zero and is flagged on the order line instead of
 * failing the webhook.
 *
 * Full refunds mark the order Refunded (migration 0012). Refunds do not
 * restock; that is a business decision handled with a manual adjustment.
 */

const { getAdminClient } = require('./admin-api');

const SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9_]+$/;
const PRODUCT_ID_RE = /^prod_[A-Za-z0-9]+$/;
const PRICE_ID_RE = /^price_[A-Za-z0-9]+$/;
const PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]+$/;
const CUSTOMER_ID_RE = /^cus_[A-Za-z0-9_]+$/;
const CURRENCY_RE = /^[A-Za-z]{3}$/;

function text(value, maxLength = 200, fallback = '') {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  return value.trim().slice(0, maxLength);
}

function nonNegativeInteger(value, fallback = 0) {
  let parsed = value;
  if (typeof parsed === 'string' && /^\d+$/.test(parsed.trim())) {
    parsed = Number.parseInt(parsed.trim(), 10);
  }
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function positiveInteger(value, fallback = 1) {
  const parsed = nonNegativeInteger(value, 0);
  return parsed > 0 ? parsed : fallback;
}

function currency(value, fallback = 'usd') {
  const candidate = text(value, 3, fallback).toLowerCase();
  return CURRENCY_RE.test(candidate) ? candidate : fallback;
}

function stripeReference(value, regex, maxLength = 255) {
  const candidate = text(value, maxLength);
  return regex.test(candidate) ? candidate : null;
}

function objectOrNull(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function extractShippingAddress(session) {
  const shipping = objectOrNull(session.shipping_details);
  const customerDetails = objectOrNull(session.customer_details);
  const source = shipping || customerDetails || {};
  const rawAddress = objectOrNull(source.address) || {};

  const name = text(source.name, 120);
  const line1 = text(rawAddress.line1, 160);
  const line2 = text(rawAddress.line2, 160);
  const city = text(rawAddress.city, 120);
  const state = text(rawAddress.state, 120);
  const postalCode = text(rawAddress.postal_code, 40);
  const country = text(rawAddress.country, 80);

  const parts = [];
  if (name) parts.push(name);
  if (line1) parts.push(line1);
  if (line2) parts.push(line2);
  const locality = [city, state, postalCode].filter(Boolean).join(' ');
  if (locality) parts.push(locality);
  if (country && country !== locality) parts.push(country);

  return {
    name,
    line1,
    line2,
    city,
    state,
    postalCode,
    country,
    formatted: parts.join(', ').slice(0, 2000),
  };
}

function extractProductReference(price) {
  if (!price) return null;
  const product = price.product;
  if (objectOrNull(product)) return stripeReference(product.id, PRODUCT_ID_RE);
  return stripeReference(product, PRODUCT_ID_RE);
}

function extractLineItems(session) {
  const data = session.line_items && Array.isArray(session.line_items.data)
    ? session.line_items.data
    : [];

  return data.filter(objectOrNull).map((item) => {
    const price = objectOrNull(item.price) || objectOrNull(item.price && item.price.price) || null;
    const priceId = price
      ? stripeReference(price.id, PRICE_ID_RE)
      : stripeReference(item.price, PRICE_ID_RE);
    const product = objectOrNull(price && price.product);
    const productId = extractProductReference(price);
    const quantity = positiveInteger(item.quantity, 1);
    const amountTotal = nonNegativeInteger(item.amount_total, 0);
    const unitAmount = nonNegativeInteger(price && price.unit_amount, 0);
    const unitPrice = unitAmount > 0
      ? unitAmount
      : nonNegativeInteger(Math.round(amountTotal / quantity), 0);
    const name = text(item.description, 300)
      || text(product && product.name, 300, 'Item');

    return {
      product_id: productId,
      stripe_price_id: priceId,
      name,
      quantity,
      unit_price: unitPrice,
      amount_total: amountTotal,
      currency: currency(item.currency, session.currency),
    };
  });
}

function buildVerifiedOrderRecord(session) {
  if (!session || typeof session !== 'object' || session.payment_status !== 'paid') {
    throw new Error('Refusing to persist an order for an unpaid Checkout Session');
  }

  const sessionId = text(session.id, 255);
  if (!SESSION_ID_RE.test(sessionId)) {
    throw new Error('Invalid Checkout Session id for order persistence');
  }

  const customerDetails = objectOrNull(session.customer_details) || {};
  const paymentIntent = objectOrNull(session.payment_intent) || {};
  const totalDetails = objectOrNull(session.total_details) || {};
  const address = extractShippingAddress(session);
  const orderCurrency = currency(session.currency);

  const paymentMethodDetails = objectOrNull(paymentIntent.payment_method_details);
  const paymentMethodType = text(
    paymentMethodDetails && paymentMethodDetails.type,
    80,
    Array.isArray(session.payment_method_types) ? text(session.payment_method_types[0], 80) : ''
  );

  const customerReference = objectOrNull(session.customer)
    ? session.customer.id
    : session.customer;
  const amountTotal = nonNegativeInteger(session.amount_total, 0);
  const subtotalFallback = Math.max(0, amountTotal
    - nonNegativeInteger(totalDetails.amount_discount, 0)
    - nonNegativeInteger(totalDetails.amount_tax, 0));
  const placedAt = Number.isFinite(Number(session.created)) && Number(session.created) > 0
    ? new Date(Number(session.created) * 1000).toISOString()
    : null;

  return {
    order: {
      id: sessionId,
      payment_status: 'Paid',
      fulfilment_status: 'Processing',
      customer_name: text(customerDetails.name, 200, text(session.customer_name, 200)),
      customer_email: text(customerDetails.email, 320, text(session.customer_email, 320)),
      customer_phone: text(customerDetails.phone, 50),
      customer_address: address.formatted,
      shipping_name: address.name,
      shipping_address_line1: address.line1,
      shipping_address_line2: address.line2,
      shipping_city: address.city,
      shipping_state: address.state,
      shipping_postal_code: address.postalCode,
      shipping_country: address.country,
      currency: orderCurrency,
      amount_total: amountTotal,
      amount_subtotal: nonNegativeInteger(session.amount_subtotal, subtotalFallback),
      amount_discount: nonNegativeInteger(totalDetails.amount_discount, 0),
      amount_tax: nonNegativeInteger(totalDetails.amount_tax, 0),
      amount_shipping: nonNegativeInteger(totalDetails.amount_shipping, 0),
      payment_intent_id: stripeReference(paymentIntent.id, PAYMENT_INTENT_ID_RE),
      payment_intent_status: text(paymentIntent.status, 80),
      payment_method_type: paymentMethodType,
      stripe_customer_id: stripeReference(customerReference, CUSTOMER_ID_RE),
      stripe_payment_status: text(session.payment_status, 40, 'paid'),
      placed_at: placedAt,
    },
    lines: extractLineItems(session),
  };
}

async function persistVerifiedOrder(session) {
  const record = buildVerifiedOrderRecord(session);
  const supabase = getAdminClient();

  const { data, error } = await supabase.rpc('record_verified_order', {
    p_order: record.order,
    p_lines: record.lines,
  });

  if (error) {
    const failure = new Error(error.message || 'Database write failed');
    failure.code = error.code || 'database_error';
    throw failure;
  }

  if (typeof data !== 'boolean') {
    throw new Error('Unexpected order persistence result from the database');
  }

  return {
    inserted: data,
    duplicate: data === false,
    sessionId: record.order.id,
  };
}

const PAYMENT_INTENT_ID_STRICT_RE = /^pi_[A-Za-z0-9_]+$/;

/**
 * Marks the order for this PaymentIntent as Refunded. Returns true when an
 * order changed, false when there was nothing to change (already refunded, or
 * no order for that payment). Throws on database errors so Stripe retries.
 */
async function markOrderRefunded(paymentIntentId) {
  if (typeof paymentIntentId !== 'string' || !PAYMENT_INTENT_ID_STRICT_RE.test(paymentIntentId)) {
    return false;
  }

  const supabase = getAdminClient();
  const { data, error } = await supabase.rpc('mark_order_refunded', {
    p_payment_intent_id: paymentIntentId,
  });

  if (error) {
    const failure = new Error(error.message || 'Database write failed');
    failure.code = error.code || 'database_error';
    throw failure;
  }

  return data === true;
}
async function recordRefundedAmount(paymentIntentId, amountRefunded) {
  if (typeof paymentIntentId !== 'string' || !/^pi_[A-Za-z0-9_]+$/.test(paymentIntentId)) return false;
  const amount = Number.isSafeInteger(amountRefunded) && amountRefunded >= 0 ? amountRefunded : 0;
  const supabase = getAdminClient();
  const { error } = await supabase
    .from('orders')
    .update({ refunded_amount: amount })
    .eq('payment_intent_id', paymentIntentId);
  if (error) {
    const failure = new Error(error.message || 'Database write failed');
    failure.code = error.code || 'database_error';
    throw failure;
  }
  return true;
}

module.exports = {
  buildVerifiedOrderRecord,
  markOrderRefunded,
  persistVerifiedOrder,
  recordRefundedAmount,
};
