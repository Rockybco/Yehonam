/**
 * /api/admin/statements — owner-only.
 * GET  ?start=YYYY-MM-DD&end=YYYY-MM-DD  -> PDF download
 * POST { start, end, email }             -> emails the PDF, logs the send
 */
const { HttpError, databaseError, getAdminClient, readJson, sendJson, safeString } = require('../../admin-api');
const { buildStatement, buildSummary } = require('../../statements');
const { sendStatementEmail } = require('../../email');

const SEND_LIMIT = 5;
const SEND_WINDOW_MS = 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function recentSendCount(supabase, adminId) {
  const since = new Date(Date.now() - SEND_WINDOW_MS).toISOString();
  const { count, error } = await supabase
    .from('statement_sends')
    .select('id', { count: 'exact', head: true })
    .eq('sent_by', adminId)
    .gte('created_at', since);
  if (error) throw databaseError(error);
  return count || 0;
}

async function logSend(supabase, row) {
  const { error } = await supabase.from('statement_sends').insert(row);
  if (error) throw databaseError(error);
}
   
async function handle(req, res, { admin, body, query, method }) {
  const supabase = getAdminClient();

  if (method === 'GET' && query.view === 'summary') {
    const summary = await buildSummary({
      startDay: safeString(query.start, 10),
      endDay: safeString(query.end, 10),
    });
    return sendJson(res, 200, summary);
  }

  if (method === 'GET') {
    const { pdf } = await buildStatement({
      startDay: safeString(query.start, 10),
      endDay: safeString(query.end, 10),
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="yehonam-statement-${query.start}-${query.end}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(pdf);
  }

  // POST: send by email
  const email = safeString(body.email, 320).toLowerCase();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid recipient email address.');

  const recent = await recentSendCount(supabase, admin.userId);
  if (recent >= SEND_LIMIT) {
    throw new HttpError(429, 'You have reached the limit of 5 statement emails per hour. Try again later.');
  }

  const startDay = safeString(body.start, 10);
  const endDay = safeString(body.end, 10);
  let built;
  try {
    built = await buildStatement({ startDay, endDay });
  } catch (error) {
    throw error;
  }

  const label = `${startDay} to ${endDay}`;
  try {
    await sendStatementEmail(email, built.pdf, label);
  } catch (error) {
    await logSend(supabase, {
      sent_by: admin.userId, recipient_email: email, period_start: startDay,
      period_end: endDay, order_count: built.count, total_amount: built.summary.net, status: 'failed',
    });
    throw new HttpError(502, 'The statement could not be sent. Check the email settings and try again.');
  }

  await logSend(supabase, {
    sent_by: admin.userId, recipient_email: email, period_start: startDay,
    period_end: endDay, order_count: built.count, total_amount: built.summary.net, status: 'sent',
  });
  return sendJson(res, 200, { sent: true, to: email, orders: built.count });
}

module.exports = (req, res) => require('../../admin-api').adminHandler(req, res, handle, ['GET', 'POST'], { requireOwner: true });
