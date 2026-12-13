/**
 * POST /api/webhook — Handles Stripe webhook events
 *
 * Stripe endpoint URL: https://yehonam.com/api/webhook
 *
 * SETUP:
 * 1. Add STRIPE_SECRET_KEY to Vercel environment variables.
 * 2. Add STRIPE_WEBHOOK_SECRET to Vercel environment variables.
 *    Stripe Dashboard → Developers → Webhooks → Add endpoint
 *    Events: checkout.session.completed and
 *            checkout.session.async_payment_succeeded (both persist paid orders
 *            and send the confirmation email), payment_intent.payment_failed,
 *            charge.refunded
 * 3. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to the environment that
 *    receives the webhook, and apply supabase/migrations/0007_order_persistence.sql.
 *
 * RAW BODY:
 * Stripe signs the exact request bytes. Vercel's Node.js helper buffers the
 * body and replays the original bytes to 'data'/'end' listeners, so reading
 * the request stream here yields the raw body. Do not access req.body in this
 * function: that returns a parsed object and would break the signature.
 *
 * IMPORTANT:
 * Paid Checkout Sessions are persisted through lib/order-persistence.js and
 * then send a branded order confirmation email through lib/email.js. The
 * Checkout Session ID is the unique order id/idempotency key, so duplicate
 * deliveries create neither a second order, duplicate order lines nor a second
 * stock deduction (stock is deducted inside the same database function, in the
 * same transaction as the order insert). Failed payments are logged only.
 * A fully refunded charge marks the order Refunded; refunds never restock.
 * Database and SMTP failures return a retryable response so Stripe can retry
 * the webhook.
 */

const { sendOrderConfirmationEmail } = require('../lib/email');
const { markOrderRefunded, persistVerifiedOrder, recordRefundedAmount } = require('../lib/order-persistence');
const { withAllLineItems } = require('../lib/stripe-session');

const MAX_BODY_BYTES = 1024 * 1024;

const { isStripeKeyAllowed } = require('../lib/stripe-env');

let stripeClient = null;

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  // Refuses a live key in Preview/local so a mistaken variable cannot charge real cards.
  if (!isStripeKeyAllowed(key)) return null;
  if (!stripeClient) {
    try {
      stripeClient = require('stripe')(key);
    } catch {
      return null;
    }
  }
  return stripeClient;
}

// Header values can be string | string[]
const first = (value) => (Array.isArray(value) ? value[0] : value);

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      if (tooLarge) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(buffer);
    });

    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks));
    });

    req.on('error', (error) => {
      if (!tooLarge) reject(error);
    });
  });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const stripe = getStripe();
  if (!stripe) {
    console.error('Webhook configuration error: STRIPE_SECRET_KEY is missing or invalid');
    return res.status(500).json({ error: 'Webhook is not configured' });
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error('Webhook configuration error: STRIPE_WEBHOOK_SECRET is missing');
    return res.status(500).json({ error: 'Webhook is not configured' });
  }

  const signature = first(req.headers['stripe-signature']);
  if (typeof signature !== 'string' || !signature) {
    return res.status(400).json({ error: 'Missing Stripe signature' });
  }

  let event;
  try {
    const rawBody = await readRawBody(req);
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (error) {
    if (error && error.message === 'Payload too large') {
      return res.status(413).json({ error: 'Payload too large' });
    }
    console.error('Webhook signature verification failed:', error.message);
    return res.status(400).json({ error: 'Invalid Stripe signature' });
  }

  // Shared by completed/async-succeeded events: re-retrieve the session
  // with expanded line items and the payment intent (the event payload is
  // not guaranteed to contain the full product data needed by persistence or
  // the email), then persist the order and send the confirmation email only
  // when the session is verified as paid. Returns the email result when paid,
  // otherwise null. A persistence failure throws so Stripe retries the event.
  async function processCompletedSession(event, eventName) {
    const retrieved = await stripe.checkout.sessions.retrieve(event.data.object.id, {
      expand: ['line_items', 'payment_intent'],
    });
    // Expanding line_items returns at most 10 lines; load the rest so the
    // order, the receipt and the stock deduction all see every line.
    const session = retrieved ? await withAllLineItems(stripe, retrieved) : retrieved;

    if (!session || session.payment_status !== 'paid') {
      console.log(
        `[stripe] ${eventName} session=${event.data.object.id} ` +
        `payment_status=${session ? session.payment_status : 'missing'} ` +
        `(not paid; no order or email)`
      );
      return null;
    }

    const persistence = await persistVerifiedOrder(session);
    console.log(
      `[stripe] ${eventName} session=${session.id} ` +
      `order=${persistence.inserted ? 'created' : 'duplicate (idempotent)'}`
    );

    const result = await sendOrderConfirmationEmail(session, stripe);
    console.log(
      `[stripe] ${eventName} session=${session.id} ` +
      `payment_status=${session.payment_status} ` +
      `amount=${session.amount_total} ${session.currency} ` +
      `email=${result.reason === 'already-sent' ? 'already-sent (deduped)' : (result.sent ? 'sent' : 'skipped')} ` +
      `reason=${result.reason || 'sent'}`
    );
    return result;
  }

  // On SMTP failure return a non-2xx response so Stripe retries the webhook;
  // the payment itself is untouched (this only re-runs webhook processing).
  function emailRetryResponse(result) {
    if (result && result.reason === 'send-failed') {
      return res.status(500).json({
        error: 'Order confirmation email failed; Stripe will retry the webhook',
      });
    }
    return null;
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const retry = emailRetryResponse(await processCompletedSession(event, 'checkout.session.completed'));
        if (retry) return retry;
        break;
      }

      case 'checkout.session.async_payment_succeeded': {
        // Fires for delayed payment methods (e.g., bank accounts, Klarna)
        // when the async payment completes. Only persist and email when the
        // session is verified as paid.
        const retry = emailRetryResponse(await processCompletedSession(event, 'checkout.session.async_payment_succeeded'));
        if (retry) return retry;
        break;
      }

      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object;
        const failureCode = paymentIntent.last_payment_error && paymentIntent.last_payment_error.code;
        console.log(
          `[stripe] payment_intent.payment_failed id=${paymentIntent.id} ` +
          `amount=${paymentIntent.amount} ${paymentIntent.currency} ` +
          `code=${failureCode || 'unknown'}`
        );
        break;
      }

      case 'charge.refunded': {
        const charge = event.data.object;
        console.log(
          `[stripe] charge.refunded id=${charge.id} ` +
          `amount_refunded=${charge.amount_refunded} ${charge.currency} ` +
          `fully_refunded=${charge.refunded === true}`
          
        );

        // Only a full refund changes the order. Partial refunds are logged
        // above and handled by the owner in Stripe.
                const paymentIntentId = typeof charge.payment_intent === 'string'
          ? charge.payment_intent
          : (charge.payment_intent && charge.payment_intent.id) || '';

        // Record the exact refunded total for every refund, partial or full,
        // so statements show real amounts.
        if (paymentIntentId) {
          await recordRefundedAmount(paymentIntentId, charge.amount_refunded);
        }

        // Only a full refund changes the order status. Partial refunds keep
        // the order Paid and show the refunded amount on the statement.
        if (charge.refunded === true) {
          if (paymentIntentId) {
            const changed = await markOrderRefunded(paymentIntentId);
            console.log(
              `[stripe] charge.refunded payment_intent=${paymentIntentId} ` +
              `order=${changed ? 'marked Refunded' : 'no Paid order to update'}`
            );
          }
        }
        break;
      }

      default:
        // Acknowledge event types this project does not act on.
        break;
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    // Returning 500 tells Stripe to retry. This covers transient database
    // failures and SMTP send failures; neither changes the payment itself.
    console.error('Webhook handler error:', error.message);
    return res.status(500).json({ error: 'Webhook handler failed' });
  }
};
