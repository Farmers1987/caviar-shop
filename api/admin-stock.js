// Admin: read and set the number of tins available to sell. Protected by ADMIN_PASSWORD (set in Vercel).
const crypto = require('crypto');
const { STOCK_ITEMS } = require('./_shared.js');
const stock = require('./_stock.js');
const guard = require('./_guard.js');
const DPD = require('./_dpd.js');
const { CATALOG } = require('./_shared.js');
const mail = require('./_mail.js');
const DPD_PHONE = process.env.DPD_PHONE || '8 700 55 700'; // DPD Lietuva, courier pickups and help

// A problem with a shop order (label download failed, or Dirva pressed "Report a problem") goes to
// Steffen and to Dirva, so both know which order it is. Never fails the request it comes from.
async function problemMail(o, title, text, key) {
  const to = [mail.NOTIFY_TO].concat((process.env.DIRVA_NOTIFY_TO || '').split(',').map((s) => s.trim()).filter(Boolean));
  const e = mail.esc;
  const how = o.delivery === 'pickup' ? 'Pickup at Dirva' : `DPD${o.parcel ? `, parcel <strong>${e(o.parcel)}</strong>` : ', no DPD shipment yet'}`;
  try {
    await mail.send(key, { to: [...new Set(to)], subject: `ACTION – ${title} – caviar order ${o.ref}`,
      html: mail.shell(`<h1 style="margin:0 0 14px;font-size:22px">${e(title)}: order ${e(o.ref)}</h1>
${mail.box('#f3c9bf', text)}
<p style="margin:0 0 6px"><strong>Order ${e(o.ref)}</strong> · ${how}<br>Customer: ${e(o.name)}${o.delivery === 'pickup' ? '' : `, ${e(o.address)}`}<br>
${o.items.map((i) => `${e(i.qty)} × ${e(i.name.replace(/^Antonius Caviar /, ''))}`).join('<br>')}</p>
${mail.button(mail.SITE + '/dirva.html', 'Open the Dirva order list')}
<p style="margin:10px 0 0;font-size:13px;color:#5b6b60">This mail goes to Steffen and Dirva. DPD problems: call DPD directly on ${DPD_PHONE}${o.parcel ? ` with parcel number ${e(o.parcel)}` : ''}.</p>`) });
    return true;
  } catch (err) { console.error('problem mail failed', err.message); return false; }
}

// ---- Shop orders (private customers): read from Stripe; our own marks live in the session's metadata. ----
async function stripe(path, key, body) {
  const r = await fetch('https://api.stripe.com/v1/' + path, { method: body ? 'POST' : 'GET', headers: Object.assign({ Authorization: `Bearer ${key}` }, body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), body });
  const d = await r.json();
  if (!r.ok) throw new Error('stripe ' + r.status + ' ' + ((d.error && d.error.message) || ''));
  return d;
}
function orderView(s) {
  const m = s.metadata || {};
  const det = s.customer_details || {};
  const ship = (s.collected_information && s.collected_information.shipping_details) || s.shipping_details || {};
  const a = ship.address || {};
  const pi = s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent : null;
  const ch = pi && pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
  const items = stock.decodeItems(m.items);
  return {
    id: s.id, ref: s.id.slice(-8).toUpperCase(), created: s.created * 1000, live: s.livemode,
    name: ship.name || det.name || '', email: det.email || '', phone: det.phone || '',
    delivery: m.delivery === 'pickup' ? 'pickup' : 'dpd', lang: m.lang === 'lt' ? 'lt' : 'en',
    address: [a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    note: (((s.custom_fields || []).find((f) => f.key === 'delivery_note') || {}).text || {}).value || '',
    items: Object.keys(items).map((k) => ({ id: k, name: CATALOG[k] ? CATALOG[k].name : k, qty: items[k] })),
    total: s.amount_total || 0, shipping: (s.total_details && s.total_details.amount_shipping) || 0,
    refunded: ch ? ch.amount_refunded || 0 : 0,
    mails: m.mails_sent === '1', shipment: m.dpd_shipment || null, parcel: m.dpd_parcel || null, pickupDate: m.dpd_pickup_date || null, pickupWindow: m.dpd_pickup_window || null,
    inDirva: m.in_dirva_at || null, collected: m.collected_at || null, shipped: m.handed_over_at || null,
    track: m.dpd_parcel ? DPD.trackingUrl(m.dpd_parcel) : null, pi: pi ? pi.id : (typeof s.payment_intent === 'string' ? s.payment_intent : null),
  };
}
// Latest DPD status per parcel (one call for up to 30 parcels). Never fails the page.
async function dpdStatuses(parcels) {
  const out = {};
  if (!parcels.length || !process.env.DPD_API_TOKEN) return out;
  try {
    const base = process.env.DPD_API_BASE || 'https://esiunta.dpd.lt/api/v1';
    const r = await fetch(`${base}/status/tracking?pknr=${parcels.slice(0, 30).join('|')}&detail=0&show_all=0&lang=en`, { headers: { Authorization: `Bearer ${process.env.DPD_API_TOKEN}`, Accept: 'application/json' } });
    const d = await r.json();
    for (const p of Array.isArray(d) ? d : []) {
      const last = (p.details || [])[(p.details || []).length - 1];
      out[p.parcelNumber] = last ? { text: last.status || last.statusName || last.description || last.message || JSON.stringify(last).slice(0, 80), at: last.dateTime || last.date || last.time || null } : { text: 'No scan yet', at: null };
    }
  } catch (e) { console.error('DPD tracking failed', e.message); }
  return out;
}
async function shopOrders(req, res, key, who) {
  const action = String((req.query && req.query.action) || '');
  if (req.method === 'POST') {
    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    b = b || {};
    const id = String(b.id || '');
    if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return res.status(400).json({ error: 'invalid' });
    const s = await stripe(`checkout/sessions/${id}`, key);
    if (s.payment_status !== 'paid') return res.status(400).json({ error: 'invalid' });
    const now = new Date().toISOString();
    const field = { in_dirva: 'in_dirva_at', collected: 'collected_at', handed_over: 'handed_over_at' }[b.mark];
    if (action === 'order_mark' && field) {
      await stripe(`checkout/sessions/${id}`, key, new URLSearchParams({ [`metadata[${field}]`]: b.undo ? '' : now }).toString());
      return res.status(200).json({ ok: true });
    }
    if (action === 'order_label') {
      const sid = s.metadata && s.metadata.dpd_shipment;
      if (!sid) return res.status(400).json({ error: 'no_shipment' });
      try { const r = await DPD.ensureLabel(sid); return res.status(200).json({ ok: true, label: r.label, parcel: r.parcel }); }
      catch (e) {
        const gone = / 404/.test(e.message);
        // At most one mail per order and day, however often the button is pressed.
        const told = await problemMail(orderView(s), 'DPD label could not be downloaded',
          `<strong>${who === 'dirva' ? 'Dirva' : 'The admin page'} tried to download the DPD label and it failed.</strong> ${gone ? 'The shipment no longer exists at DPD – create a new one in the DPD portal (esiunta.dpd.lt).' : `DPD did not answer properly. Dirva has been asked to try again and, if it keeps failing, to call DPD on ${DPD_PHONE}.`} Error: ${mail.esc(e.message.slice(0, 200))}`,
          `${id}-labelfail-${now.slice(0, 10)}`);
        return res.status(gone ? 410 : 502).json({ error: gone ? 'dpd_gone' : 'dpd_failed', told });
      }
    }
    // Books the DPD courier for an order whose automatic booking failed (or never ran). One pickup per day:
    // if one is already booked at Dirva for that date (by the site or by hand in the portal), it is reused.
    if (action === 'order_pickup') {
      const m = s.metadata || {};
      if (!m.dpd_shipment) return res.status(400).json({ error: 'no_shipment' });
      if (m.dpd_pickup_date) return res.status(200).json({ ok: true, existing: true, date: m.dpd_pickup_date });
      try {
        const plan = await DPD.planPickup();
        const setDate = () => stripe(`checkout/sessions/${id}`, key, new URLSearchParams({ 'metadata[dpd_pickup_date]': plan.date, 'metadata[dpd_pickup_window]': `${plan.from}-${plan.to}` }).toString());
        const had = (await DPD.pickupMarked(plan.date).catch(() => false)) || await DPD.pickupOn(plan.date).catch(() => null);
        if (had) { await DPD.markPickup(plan.date).catch(() => {}); await setDate(); return res.status(200).json({ ok: true, existing: true, date: plan.date, from: plan.from, to: plan.to }); }
        const r = await DPD.orderPickup(plan, m.dpd_shipment);
        await DPD.markPickup(plan.date).catch(() => {});
        await setDate();
        console.log('DPD pickup booked from admin', id.slice(-8), plan.date, plan.from, plan.to, r.ref);
        return res.status(200).json({ ok: true, date: plan.date, from: plan.from, to: plan.to, ref: r.ref || null });
      } catch (e) {
        console.error('DPD pickup from admin failed', e.message);
        return res.status(502).json({ error: 'dpd_failed' });
      }
    }
    if (action === 'order_problem') {
      const text = String(b.text || '').trim().slice(0, 1000);
      if (text.length < 3) return res.status(400).json({ error: 'invalid' });
      const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
      const ok = await problemMail(orderView(s), `${who === 'dirva' ? 'Dirva' : 'Admin'} reports a problem`,
        `<strong>Message from ${who === 'dirva' ? 'Dirva' : 'the admin page'}:</strong><br>${mail.esc(text).replace(/\n/g, '<br>')}`, `${id}-problem-${hash}`);
      return ok ? res.status(200).json({ ok: true }) : res.status(502).json({ error: 'mail_failed' });
    }
    return res.status(400).json({ error: 'invalid' });
  }
  // List: paid checkouts of the last 90 days, newest first (up to 300).
  // The list starts on 30 Nov 2026 13:10 (Vilnius) so earlier tests don't clutter it; SHOP_ORDERS_SINCE (ISO date) overrides.
  const start = Math.floor(Date.parse(process.env.SHOP_ORDERS_SINCE || '2026-11-30T11:10:00Z') / 1000) || 0;
  const since = Math.max(start, Math.floor(Date.now() / 1000) - 90 * 86400);
  let list = [], after = null;
  for (let i = 0; i < 3; i++) {
    const q = new URLSearchParams({ limit: '100', 'created[gte]': String(since), status: 'complete' });
    q.append('expand[]', 'data.payment_intent.latest_charge');
    if (after) q.set('starting_after', after);
    const d = await stripe('checkout/sessions?' + q.toString(), key);
    list = list.concat(d.data || []);
    if (!d.has_more || !d.data.length) break;
    after = d.data[d.data.length - 1].id;
  }
  const orders = list.filter((s) => s.payment_status === 'paid').map(orderView);
  const recent = orders.filter((o) => o.parcel && !o.refunded && Date.now() - o.created < 21 * 86400000).map((o) => o.parcel);
  const st = await dpdStatuses(recent);
  orders.forEach((o) => { if (o.parcel) o.dpdStatus = st[o.parcel] || null; });
  // Orders without a stored courier window: ask DPD for that day's pickup (once per date, today and later only).
  const today = DPD.vilniusNow().date;
  const need = [...new Set(orders.filter((o) => o.pickupDate && !o.pickupWindow && !o.shipped && o.pickupDate >= today).map((o) => o.pickupDate))].slice(0, 5);
  const wins = {};
  await Promise.all(need.map((d) => DPD.pickupWindow(d).then((w) => { wins[d] = w; }).catch(() => {})));
  orders.forEach((o) => { if (!o.pickupWindow && wins[o.pickupDate]) o.pickupWindow = wins[o.pickupDate]; });
  if (who !== 'admin') orders.forEach((o) => { delete o.pi; });
  return res.status(200).json({ role: who, orders, test: !!(key && key.startsWith('sk_test')) || /^rk_test/.test(key || '') });
}

// ---- Reviews (admin only): list all, approve or reject. Rejecting is for spam and abuse only. ----
async function reviewAdmin(req, res) {
  const R = require('./_reviews.js');
  const all = await R.readAll();
  if (req.method === 'POST') {
    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    b = b || {};
    const st = { approve: 'approved', reject: 'rejected', pending: 'pending' }[b.set];
    const r = all.find((x) => x.id === String(b.id || ''));
    if (!st || !r) return res.status(400).json({ error: 'invalid' });
    r.status = st; r.decidedAt = new Date().toISOString();
    await R.writeAll(all);
  }
  return res.status(200).json({ reviews: all.map((r) => ({ id: r.id, at: r.at, lang: r.lang, name: r.name, text: r.text, ratings: r.ratings, status: r.status })), names: R.CAVIAR_NAMES, minShown: R.MIN_SHOWN });
}

function same(want, got) {
  if ((want || '').length < 12 || !got) return false;
  const a = crypto.createHash('sha256').update(want).digest();
  const b = crypto.createHash('sha256').update(got).digest();
  return crypto.timingSafeEqual(a, b);
}
// 'admin' (everything) or 'dirva' (shop orders only: pickups, labels, hand-overs), or null.
function role(req) {
  const got = String(req.headers['x-admin-password'] || '');
  if (same(process.env.ADMIN_PASSWORD, got)) return 'admin';
  if (same(process.env.DIRVA_PASSWORD, got)) return 'dirva';
  return null;
}
function allowed(req) { return !!role(req); }

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  // A password under 12 characters is treated as not set, so a weak one can never be used.
  if ((process.env.ADMIN_PASSWORD || '').length < 12) return res.status(503).json({ error: 'no_password' });
  if (!stock.enabled()) return res.status(503).json({ error: 'no_storage' });
  if (await guard.adminLocked(req)) return res.status(429).json({ error: 'locked' });
  if (!allowed(req)) {
    // Only an actual password counts as a guess; a visit without one (opening the page, link previews) does not.
    if (req.headers['x-admin-password']) await guard.adminFailed(req);
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({ error: 'wrong_password' });
  }
  const key = process.env.STRIPE_SECRET_KEY;
  try {
    const who = role(req);
    const act = String((req.query && req.query.action) || '');
    // Dirva's other orders (made by hand, B2B): see api/_jobs.js. Creating and cancelling is for the admin only.
    if (/^job_/.test(act)) {
      const J = require('./_jobs.js');
      const db = require('./_db.js');
      if (!db.enabled()) return res.status(503).json({ error: 'no_database' });
      let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
      b = b || {};
      const adminOnly = { job_create: 1, job_cancel: 1, job_products: 1 };
      if (adminOnly[act] && who !== 'admin') return res.status(403).json({ error: 'forbidden' });
      if (req.method === 'GET' && act === 'job_list') return res.status(200).json(Object.assign({ role: who }, await J.list()));
      if (req.method === 'GET' && act === 'job_products') return res.status(200).json({ products: await J.products() });
      const fn = { job_create: J.createManual, job_pack: (x) => J.pack(x, who), job_unpack: J.unpack, job_step: J.step, job_cancel: J.cancel, job_label: J.label, job_courier: J.courier }[act];
      if (req.method !== 'POST' || !fn) return res.status(400).json({ error: 'invalid' });
      const r = await fn(b);
      return res.status(r.code).json(r.body);
    }
    if (/^order/.test(act)) {
      if (!key) return res.status(503).json({ error: 'failed' });
      return await shopOrders(req, res, key, who);
    }
    if (who !== 'admin') return res.status(403).json({ error: 'forbidden' });
    if (/^review/.test(String((req.query && req.query.action) || ''))) return await reviewAdmin(req, res);
    if (String((req.query && req.query.action) || '') === 'sms_test' && req.method === 'POST') {
      const SMS = require('./_sms.js');
      if (!SMS.configured()) return res.status(400).json({ error: 'sms_not_configured' });
      try { return res.status(200).json({ ok: true, sent: await SMS.send('Bandomoji zinute is Farmers & Company: SMS apie naujus uzsakymus veikia.') }); }
      catch (e) { console.error('SMS test failed', e.message); return res.status(502).json({ error: 'sms_failed', detail: e.message.slice(0, 200) }); }
    }
    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
      if (!body || typeof body.counts !== 'object') return res.status(400).json({ error: 'invalid' });
      await stock.saveSnapshot(body.counts, 'admin', body.batches);
    } else if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'method' });
    }
    const av = key ? await stock.availability(key, { fresh: true }) : null;
    const products = Object.keys(STOCK_ITEMS).map((k) => ({
      id: k, name: STOCK_ITEMS[k].name,
      available: av ? av.available[k] : null,
      soldSince: av ? av.taken[k] || 0 : 0,
      batches: av && av.batches[k] ? stock.remainingBatches(av.batches[k], av.taken[k], (av.picks || {})[k]) : [],
    }));
    return res.status(200).json({ on: !!av, setAt: av ? av.setAt : null, products });
  } catch (e) {
    console.error('admin stock failed', e.message);
    return res.status(500).json({ error: 'failed' });
  }
};
