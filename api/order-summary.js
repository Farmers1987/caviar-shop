// What the thank-you page needs to report a purchase to Analytics: order ref, value and items.
// Only for paid sessions, and no personal data (no name, email, address).
const { CATALOG } = require('./_shared.js');
const stock = require('./_stock.js');
const R = require('./_reviews.js');

// Reviews share this function (the plan allows 12 functions): /api/review is rewritten here.
async function reviews(req, res, key) {
  const qs = new URL(req.url, 'http://x').searchParams;
  const action = String((req.query && req.query.action) || qs.get('action') || '');
  res.setHeader('X-Robots-Tag', 'noindex');
  try {
    if (action === 'public') {
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
      return res.status(200).json(R.publicView(await R.readAll()));
    }
    res.setHeader('Cache-Control', 'no-store');
    if (action === 'cron' || action === 'dpdwatch') {
      // Vercel Cron sends "Authorization: Bearer <CRON_SECRET>" when CRON_SECRET is set; without it,
      // only Vercel's cron caller is accepted. Sending is idempotent (one mail per order) either way.
      const secret = process.env.CRON_SECRET;
      const ok = secret ? req.headers.authorization === 'Bearer ' + secret : /vercel-cron/i.test(String(req.headers['user-agent'] || ''));
      if (!ok) return res.status(401).json({ error: 'unauthorized' });
      if (!key) return res.status(503).json({ error: 'failed' });
      // Afternoon run: DPD parcels the courier has not collected yet -> Dirva calls DPD.
      if (action === 'dpdwatch') {
        const w = await require('./_dpdwatch.js').run(key);
        console.log('dpd watch', JSON.stringify(w));
        return res.status(200).json(w);
      }
      const out = await R.sendDue(key);
      console.log('review asks', JSON.stringify(out));
      // Same daily run: Steffen's mail about tins expiring within 30 days.
      try { out.expiry = await require('./_expiry.js').sendDaily(key); console.log('expiry mail', JSON.stringify(out.expiry)); }
      catch (e) { console.error('expiry mail failed', e.message); out.expiry = { error: true }; }
      return res.status(200).json(out);
    }
    if (!key) return res.status(503).json({ error: 'failed' });
    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    b = b || {};
    const id = String(b.o || qs.get('o') || ''), tok = String(b.t || qs.get('t') || '');
    if (action === 'order' && req.method === 'GET') {
      const o = await R.orderForReview(id, tok, key);
      if (!o) return res.status(404).json({ error: 'invalid' });
      return res.status(200).json({ lang: o.lang, done: o.done, name: o.name, caviars: o.caviars, google: o.google });
    }
    if (action === 'submit' && req.method === 'POST') {
      const r = await R.submit(id, tok, b, key);
      return res.status(r.status || 200).json(r.error ? { error: r.error } : { ok: true, google: r.google });
    }
    return res.status(400).json({ error: 'invalid' });
  } catch (e) {
    console.error('reviews failed', e.message);
    return res.status(500).json({ error: 'failed' });
  }
}

module.exports = async (req, res) => {
  const key0 = process.env.STRIPE_SECRET_KEY;
  if (String((req.query && req.query.review) || new URL(req.url, 'http://x').searchParams.get('review') || '') === '1') return reviews(req, res, key0);
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.STRIPE_SECRET_KEY;
  const id = String((req.query && req.query.session_id) || new URL(req.url, 'http://x').searchParams.get('session_id') || '');
  if (!key || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return res.status(400).json({ error: 'bad_session' });
  try {
    const r = await fetch(`https://api.stripe.com/v1/checkout/sessions/${id}`, { headers: { Authorization: `Bearer ${key}` } });
    const s = await r.json();
    if (!r.ok || s.payment_status !== 'paid') return res.status(404).json({ error: 'not_paid' });
    const items = stock.decodeItems(s.metadata && s.metadata.items);
    return res.status(200).json({
      transaction_id: id.slice(-8).toUpperCase(),
      currency: 'EUR',
      value: (s.amount_total || 0) / 100,
      shipping: ((s.shipping_cost && s.shipping_cost.amount_total) || 0) / 100,
      items: Object.keys(items).map((k) => ({ item_id: k, item_name: CATALOG[k].name, price: CATALOG[k].cents / 100, quantity: items[k] })),
    });
  } catch (e) {
    console.error('order summary failed', e.message);
    return res.status(502).json({ error: 'failed' });
  }
};
