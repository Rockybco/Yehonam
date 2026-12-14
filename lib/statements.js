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

module.exports = { buildStatement, resolveRange, summarise };