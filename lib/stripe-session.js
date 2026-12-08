/**
 * Checkout Session helpers.
 *
 * stripe.checkout.sessions.retrieve(id, { expand: ['line_items'] }) returns at
 * most 10 line items (has_more is true when there are more). Checkout allows up
 * to 20 lines, so orders, receipts and stock deductions must page through the
 * rest or they silently lose lines.
 */

const MAX_LINE_ITEMS = 200;

/**
 * Returns the session with every line item loaded. Returns the same object
 * when nothing is missing.
 */
async function withAllLineItems(stripe, session) {
  const current = session && session.line_items;
  if (!current || current.has_more !== true) return session;

  const all = [];
  const listing = stripe.checkout.sessions.listLineItems(session.id, { limit: 100 });

  if (listing && typeof listing[Symbol.asyncIterator] === 'function') {
    for await (const item of listing) {
      all.push(item);
      if (all.length >= MAX_LINE_ITEMS) break;
    }
  } else {
    let page = await listing;
    while (page) {
      all.push(...(Array.isArray(page.data) ? page.data : []));
      if (!page.has_more || all.length >= MAX_LINE_ITEMS || !page.data || page.data.length === 0) break;
      page = await stripe.checkout.sessions.listLineItems(session.id, {
        limit: 100,
        starting_after: page.data[page.data.length - 1].id,
      });
    }
  }

  return { ...session, line_items: { ...current, data: all, has_more: false } };
}

module.exports = { withAllLineItems };
