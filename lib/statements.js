/**
 * Builds the monthly-style transaction statement as a PDF.
 * Reads verified orders (payment_status 'Paid' or 'Refunded') placed in
 * [start, end] inclusive, UTC dates. Amounts are integer cents.
 *
 * pdfkit is loaded lazily so that a failure in it can never crash the
 * admin dispatcher (the crash that broke sign-in on production).
 */
const { getAdminClient, HttpError } = require('./admin-api');

async function loadPdfKit() {
  const mod = await import('pdfkit');
  return mod.default || mod;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;
const INCLUDED_STATUSES = ['Paid', 'Refunded'];

function parseDay(value, label) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) {
    throw new HttpError(400, `${label} must be a date in YYYY-MM-DD format.`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `${label} is not a valid date.`);
  return date;
}

function resolveRange(startValue, endValue) {
  const start = parseDay(startValue, 'Start date');
  const endDay = parseDay(endValue, 'End date');
  if (endDay < start) throw new HttpError(400, 'End date must be on or after the start date.');
  const days = (endDay - start) / 86400000 + 1;
  if (days > MAX_RANGE_DAYS) throw new HttpError(400, 'The statement range cannot exceed one year.');
  const end = new Date(endDay.getTime() + 86400000); // exclusive upper bound
  return { start, end, startDay: startValue, endDay: endValue };
}

async function loadOrders(range) {
  const supabase = getAdminClient();
  const { data, error } = await supabase
    .from('orders')
    .select('id, customer_name, customer_email, currency, placed_at, payment_status, amount_total, amount_discount, refunded_amount')
    .in('payment_status', INCLUDED_STATUSES)
    .gte('placed_at', range.start.toISOString())
    .lt('placed_at', range.end.toISOString())
    .order('placed_at', { ascending: true })
    .limit(5000);
  if (error) throw new HttpError(500, 'Unable to load orders for the statement.');
  return (data || []).map((row) => {
    const charged = Number.isInteger(row.amount_total) ? row.amount_total : 0;
    const refunded = Number.isInteger(row.refunded_amount) ? row.refunded_amount : 0;
    const discount = Number.isInteger(row.amount_discount) ? row.amount_discount : 0;
    const refundedCapped = Math.min(refunded, charged);
    return {
      id: row.id,
      date: row.placed_at,
      customer: row.customer_name || row.customer_email || 'Customer',
      currency: (row.currency || 'usd').toUpperCase(),
      discount,
      charged,
      refunded: refundedCapped,
      net: charged - refundedCapped,
    };
  });
}

function money(cents, currency) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

function summarise(rows) {
  return rows.reduce((t, r) => ({
    count: t.count + 1,
    charged: t.charged + r.charged,
    discount: t.discount + r.discount,
    refunded: t.refunded + r.refunded,
    net: t.net + r.net,
  }), { count: 0, charged: 0, discount: 0, refunded: 0, net: 0 });
}

async function buildPdf(rows, range, generatedAt) {
  const PDFDocument = await loadPdfKit();

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const currency = rows[0] ? rows[0].currency : 'USD';
    const totals = summarise(rows);

    doc.fontSize(18).text('Yehonam Suds: Transaction Statement', { align: 'left' });
    doc.fontSize(10).text(`Period: ${range.startDay} to ${range.endDay} (UTC)`);
    doc.text(`Generated: ${generatedAt.toISOString()}`);
    doc.moveDown();

    doc.fontSize(12).text('Summary');
    doc.fontSize(10)
      .text(`Orders: ${totals.count}`)
      .text(`Charged: ${money(totals.charged, currency)}`)
      .text(`Discounts: ${money(totals.discount, currency)}`)
      .text(`Refunded: ${money(totals.refunded, currency)}`)
      .text(`Net: ${money(totals.net, currency)}`);
    doc.moveDown();

    doc.fontSize(9).text('Date        Order                        Customer               Charged    Refunded   Net', { continued: false });
    doc.moveTo(40, doc.y).lineTo(555, doc.y).stroke();
    doc.moveDown(0.3);

    for (const r of rows) {
      const line = [
        r.date.slice(0, 10),
        r.id.slice(0, 28).padEnd(28),
        String(r.customer).slice(0, 20).padEnd(20),
        money(r.charged, currency).padStart(10),
        money(r.refunded, currency).padStart(10),
        money(r.net, currency).padStart(10),
      ].join('  ');
      doc.fontSize(8).font('Courier').text(line);
    }

    if (rows.length === 0) {
      doc.font('Helvetica').fontSize(10).text('No paid orders in this period.');
    }

    doc.end();
  });
}

async function buildStatement({ startDay, endDay }) {
  const range = resolveRange(startDay, endDay);
  const rows = await loadOrders(range);
  const pdf = await buildPdf(rows, range, new Date());
  return { pdf, summary: summarise(rows), count: rows.length, range };
}
function monthKey(iso) {
  return iso.slice(0, 7);
}

function lastSixMonths(endDay) {
  const [y, m] = endDay.split('-').map(Number);
  const months = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  return months;
}

// Allocates each order's refund across its lines in proportion to line amount,
// so line nets add up exactly to the order net.
function allocateRefund(lineAmounts, refund) {
  const total = lineAmounts.reduce((s, a) => s + a, 0);
  if (total <= 0 || refund <= 0) return lineAmounts.map(() => 0);
  let remaining = refund;
  return lineAmounts.map((amount, i) => {
    if (i === lineAmounts.length - 1) return remaining;
    const share = Math.floor((refund * amount) / total);
    remaining -= share;
    return share;
  });
}

async function buildSummary({ startDay, endDay }) {
  const range = resolveRange(startDay, endDay);
  const supabase = getAdminClient();

  const months = lastSixMonths(endDay);
  const sixMonthStart = new Date(`${months[0]}-01T00:00:00.000Z`);

  const { data: orders, error: orderError } = await supabase
    .from('orders')
    .select('id, placed_at, amount_total, refunded_amount, payment_status')
    .in('payment_status', INCLUDED_STATUSES)
    .gte('placed_at', sixMonthStart.toISOString())
    .lt('placed_at', new Date(range.end.getTime()).toISOString())
    .limit(5000);
  if (orderError) throw new HttpError(500, 'Unable to load orders for the summary.');

  const orderIds = (orders || []).map((o) => o.id);
  const { data: lines, error: lineError } = orderIds.length
    ? await supabase
        .from('order_lines')
        .select('order_id, product_id, name, amount_total')
        .in('order_id', orderIds)
        .limit(20000)
    : { data: [], error: null };
  if (lineError) throw new HttpError(500, 'Unable to load order lines for the summary.');

  const orderById = new Map((orders || []).map((o) => [o.id, o]));
  const linesByOrder = new Map();
  for (const line of lines || []) {
    const list = linesByOrder.get(line.order_id) || [];
    list.push(line);
    linesByOrder.set(line.order_id, list);
  }

  // Net per order, allocated to its lines.
  const monthly = Object.fromEntries(months.map((m) => [m, 0]));
  const products = new Map();
  for (const order of orders || []) {
    const charged = Number.isInteger(order.amount_total) ? order.amount_total : 0;
    const refunded = Math.min(Number.isInteger(order.refunded_amount) ? order.refunded_amount : 0, charged);
    const net = charged - refunded;
    const key = monthKey(order.placed_at);
    if (key in monthly) monthly[key] += net;

    const orderLines = linesByOrder.get(order.id) || [];
    const lineAmounts = orderLines.map((l) => (Number.isInteger(l.amount_total) ? l.amount_total : 0));
    const refundShares = allocateRefund(lineAmounts, refunded);
    orderLines.forEach((line, i) => {
    const placedInRange = new Date(order.placed_at) >= range.start && new Date(order.placed_at) < range.end;
      if (!placedInRange) return;
      const lineNet = lineAmounts[i] - refundShares[i];
      const id = line.product_id || 'unknown';
      const entry = products.get(id) || { productId: id, name: line.name || 'Unnamed product', net: 0 };
      entry.net += lineNet;
      products.set(id, entry);
    });
  }

  const breakdown = [...products.values()].sort((a, b) => b.net - a.net);
  const total = breakdown.reduce((s, p) => s + p.net, 0);
  breakdown.forEach((p) => { p.share = total > 0 ? p.net / total : 0; });

  return {
    months: months.map((m) => ({ month: m, net: monthly[m] })),
    breakdown,
    total,
  };
}

module.exports = { buildStatement, buildSummary, resolveRange, summarise };
