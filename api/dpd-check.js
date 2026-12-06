// DPD connection check and a guarded test tool. Remove before launch (see the checklist).
//   GET /api/dpd-check                          read-only: does the token work, which services
//   GET /api/dpd-check?action=test&key=…        creates ONE test shipment + label, never a pickup
//   GET /api/dpd-check?action=remove&id=…&key=… removes a shipment from the DPD list
//   GET /api/dpd-check?action=order&session=cs_test_…&key=…  runs the order step (mails + DPD) for a
//       paid SANDBOX checkout, because Stripe cannot reach the site while the Vercel lock is on.
// The test actions only work while DPD_TEST_KEY is set in Vercel (delete it after testing).
// Without a pickup request DPD sends no courier; the test shipment is addressed to Dirva and
// named "TEST – NESIŲSTI", so it is easy to recognise in esiunta.dpd.lt.

const crypto = require('crypto');
const DPD = require('./_dpd.js');
const BASE = process.env.DPD_API_BASE || 'https://esiunta.dpd.lt/api/v1';

function keyOk(req) {
  const want = process.env.DPD_TEST_KEY || '';
  const got = String((req.query && req.query.key) || '');
  if (want.length < 20 || !got) return false;
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(want).digest(), crypto.createHash('sha256').update(got).digest());
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  // Temporary: says only whether the Meta Conversions API token works (never shows it). Removed with this file.
  if (String((req.query && req.query.action) || '') === 'meta') {
    const t = process.env.META_CAPI_TOKEN;
    if (!t) return res.status(200).json({ ok: false, reason: 'META_CAPI_TOKEN not set' });
    const pixel = process.env.META_PIXEL_ID || '1693836615781357';
    const v = process.env.META_API_VERSION || 'v23.0';
    try {
      // Sends one test event only (test_event_code), which Meta keeps out of real reporting.
      const body = { data: [{ event_name: 'PageView', event_time: Math.floor(Date.now() / 1000), action_source: 'website', event_source_url: 'https://caviar.farmersandcompany.lt/', user_data: { client_user_agent: 'token-check', client_ip_address: '127.0.0.1' } }], test_event_code: process.env.META_TEST_EVENT_CODE || 'TEST00000' };
      const r = await fetch(`https://graph.facebook.com/${v}/${pixel}/events?access_token=${encodeURIComponent(t)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      return res.status(200).json({ ok: r.ok && j.events_received === 1, status: r.status, events_received: j.events_received || 0, error: j.error ? (j.error.type + ' ' + j.error.code + ': ' + String(j.error.message || '').slice(0, 200)) : null });
    } catch (e) { return res.status(200).json({ ok: false, error: 'network' }); }
  }
  const token = process.env.DPD_API_TOKEN;
  if (!token) return res.status(503).json({ ok: false, error: 'DPD_API_TOKEN is not set in Vercel' });
  const action = String((req.query && req.query.action) || '');

  if (action === 'list') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    const r = await fetch(`${BASE}/shipments?limit=10`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    return res.status(200).json({ ok: r.ok, status: r.status, body: (await r.text()).slice(0, 4000) });
  }
  // Read-only look at DPD (GET only, fixed list of paths), to learn how pickups, manifests and time frames work.
  if (action === 'get') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    const path = String((req.query && req.query.path) || '');
    if (!/^(pickup-timeframes|pickups|shipments\/lead-time|manifests|shipments\/manifests|status\/tracking|auth\/me|services)(\?[A-Za-z0-9_=&%|.\-\[\]]*)?$/.test(path)) return res.status(400).json({ ok: false, error: 'path not allowed' });
    const r = await fetch(`${BASE}/${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    return res.status(200).json({ ok: r.ok, status: r.status, body: (await r.text()).slice(0, 12000) });
  }
  if (action === 'swagger') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    const root = BASE.replace(/\/v1$/, '');
    const out = {};
    for (const u of [root, root + '/docs.json', root + '/doc.json', root + '/swagger.json', root + '/openapi.json', root + '/v1/doc.json', root + '/docs?format=json']) {
      try { const r = await fetch(u, { headers: { Accept: 'application/json' } }); const t = await r.text(); out[u] = { status: r.status, type: r.headers.get('content-type'), len: t.length, head: t.slice(0, 300) }; if (r.ok && /json/.test(r.headers.get('content-type') || '') && t.length > 5000) { out.spec = u; break; } } catch (e) { out[u] = e.message; }
    }
    return res.status(200).json(out);
  }
  if (action === 'spec') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    const u = String(req.query.u || ''); if (!u.startsWith(new URL(BASE).origin + '/')) return res.status(400).json({ ok: false });
    const r = await fetch(u, { headers: { Accept: 'application/json' } }); const txt = await r.text();
    let spec; try { spec = JSON.parse(txt); } catch (e) { return res.status(200).json({ status: r.status, text: txt.slice(0, 20000) }); }
    const want = String(req.query.grep || 'pickup|manifest|timeframe|label|tracking');
    const paths = Object.keys(spec.paths || {}).filter((k) => new RegExp(want, 'i').test(k));
    const pick = {}; paths.forEach((k) => { pick[k] = spec.paths[k]; });
    return res.status(200).json({ all: Object.keys(spec.paths || {}), detail: JSON.stringify(pick).slice(0, 60000) });
  }
  if (action === 'recent') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    const sk = process.env.STRIPE_SECRET_KEY || '';
    if (!sk.startsWith('sk_test_') && !sk.startsWith('rk_test_')) return res.status(400).json({ ok: false, error: 'only with the sandbox key' });
    const r = await fetch('https://api.stripe.com/v1/checkout/sessions?limit=5', { headers: { Authorization: `Bearer ${sk}` } });
    const d = await r.json();
    return res.status(200).json({ ok: r.ok, sessions: (d.data || []).map((x) => ({ id: x.id, created: new Date(x.created * 1000).toISOString(), paid: x.payment_status, total: x.amount_total, delivery: (x.metadata && x.metadata.delivery) || 'dpd', mails_sent: (x.metadata && x.metadata.mails_sent) || null })) });
  }
  if (action === 'order') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    const id = String((req.query && req.query.session) || '');
    if (!/^cs_test_[A-Za-z0-9]+$/.test(id)) return res.status(400).json({ ok: false, error: 'only sandbox sessions (cs_test_…)' });
    const hook = require('./stripe-webhook.js');
    let status = 200, body = null;
    const fakeRes = { setHeader() {}, status(c) { status = c; return this; }, json(b) { body = b; return this; } };
    await hook({ method: 'POST', body: { type: 'checkout.session.completed', data: { object: { id } } }, headers: {} }, fakeRes);
    return res.status(200).json({ ok: status === 200, webhookStatus: status, result: body });
  }
  if (action === 'label') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    try { const r = await DPD.ensureLabel(String(req.query.id || '').slice(0, 64)); return res.status(200).json({ ok: true, parcel: r.parcel, tracking: r.parcel ? DPD.trackingUrl(r.parcel) : null, label: r.label }); }
    catch (e) { return res.status(502).json({ ok: false, error: e.message.slice(0, 500) }); }
  }
  if (action === 'test' || action === 'remove') {
    if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'test tool is off' });
    try {
      if (action === 'remove') {
        const how = await DPD.removeShipment(String(req.query.id || '').slice(0, 64));
        return res.status(200).json({ ok: true, removed: req.query.id, how });
      }
      const s = DPD.sender();
      const shipment = await DPD.createShipment({
        ref: 'TEST-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, ''),
        name: 'TEST – NESIŲSTI', email: 'sp@farmersandcompany.lt', phone: s.phone, note: 'TEST - nesiųsti / do not ship',
        address: { line1: 'Dominikonų g. 11', postal_code: '01131', city: 'Vilnius', country: 'LT' },
      });
      const label = shipment.label || null; delete shipment.label;
      return res.status(200).json({ ok: true, shipment, tracking: shipment.parcel ? DPD.trackingUrl(shipment.parcel) : null, sender: s, label });
    } catch (e) {
      return res.status(502).json({ ok: false, error: e.message.slice(0, 500) });
    }
  }

  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const out = { ok: false, base: BASE, mode: DPD.mode(), sender: DPD.sender(), services: {} };
  try {
    for (const serviceType of ['Private', 'Business']) {
      const r = await fetch(`${BASE}/services?countryFrom=LT&countryTo=LT&serviceType=${serviceType}`, { headers });
      const text = await r.text();
      let data; try { data = JSON.parse(text); } catch (e) { data = null; }
      if (r.status === 401 || r.status === 403) return res.status(200).json({ ok: false, base: BASE, status: r.status, error: 'DPD rejected the token' });
      const list = Array.isArray(data) ? data : (data && (data.items || data.services || data.data)) || [];
      out.services[serviceType] = {
        status: r.status,
        items: Array.isArray(list) ? list.map((x) => ({ alias: x.serviceAlias || x.alias || null, name: x.name || x.title || x.serviceName || null })) : [],
        raw: Array.isArray(list) && list.length ? undefined : text.slice(0, 400),
      };
    }
    out.ok = true;
    return res.status(200).json(out);
  } catch (e) {
    return res.status(502).json({ ok: false, base: BASE, error: 'Could not reach DPD', detail: e && e.message });
  }
};
