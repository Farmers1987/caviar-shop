const { CATALOG, freeFromCents, shippingFeeCents, productName } = require('./_shared.js');
const stock = require('./_stock.js');
const guard = require('./_guard.js');

async function metaCheckout(req, body, items, totalCents, eid, origin, lang) {
  const token = process.env.META_CAPI_TOKEN, pixel = process.env.META_PIXEL_ID || '1693836615781357';
  if (!token) return;
  const ok = (v, max) => typeof v === 'string' && v.length <= max && /^[A-Za-z0-9._\-]+$/.test(v);
  const user = {};
  if (ok(body.fbp, 120)) user.fbp = body.fbp;
  if (ok(body.fbc, 400)) user.fbc = body.fbc;
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (ip && ip.length <= 45) user.client_ip_address = ip;
  const ua = String(req.headers['user-agent'] || '').slice(0, 400);
  if (ua) user.client_user_agent = ua;
  const list = items.map((it) => ({ id: String(it.id), quantity: Number(it.qty), item_price: CATALOG[String(it.id)].cents / 100 }));
  const payload = { data: [{
    event_name: 'InitiateCheckout', event_time: Math.floor(Date.now() / 1000), event_id: eid, action_source: 'website',
    event_source_url: origin + (lang === 'lt' ? '/lt' : '/'), user_data: user,
    custom_data: { currency: 'EUR', value: totalCents / 100, content_type: 'product', content_ids: list.map((c) => c.id), contents: list, num_items: list.reduce((a, c) => a + c.quantity, 0) },
  }] };
  if (process.env.META_TEST_EVENT_CODE) payload.test_event_code = process.env.META_TEST_EVENT_CODE;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const r = await fetch(`https://graph.facebook.com/${process.env.META_API_VERSION || 'v23.0'}/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: ctrl.signal,
    });
    if (!r.ok) console.error('Meta CAPI checkout', r.status, (await r.text()).slice(0, 300));
  } catch (e) { console.error('Meta CAPI checkout failed', e.message); }
  finally { clearTimeout(timer); }
}

// Texts on the Stripe payment page, per language.
const TEXT = {
  en: {
    note: 'Note for the courier (door code, floor)',
    submit: 'Caviar is a perishable food and cannot be returned once delivered, unless it is faulty. If you add a note for the courier, we pass it on to DPD exactly as you write it. Please check door codes and instructions carefully, as the information you give is your responsibility.',
    shipping: 'Chilled delivery in Lithuania, within 1–2 working days',
    pickup: 'Pick-up at Dirva, Dominikonų g. 11, Vilnius (from the next day Dirva is open)',
    submitPickup: 'Caviar is a perishable food and cannot be returned once collected, unless it is faulty. Your order will be ready to collect at Dirva, Dominikonų g. 11, Vilnius, from the next day Dirva is open (Tuesday–Saturday 11:00–19:00, Sunday 11:00–17:00, closed on Mondays). Please bring your order number (for example the order confirmation email) so the shop can check your order when you collect it.',
  },
  lt: {
    note: 'Žinutė kurjeriui (durų kodas, aukštas)',
    submit: 'Ikrai yra greitai gendantis maisto produktas, todėl pristatyti negrąžinami, nebent turi trūkumų. Jei parašysite žinutę kurjeriui, perduosime ją DPD tiksliai taip, kaip parašėte. Atidžiai patikrinkite durų kodus ir nurodymus – už pateiktą informaciją atsakote jūs.',
    shipping: 'Atvėsintas pristatymas Lietuvoje per 1–2 darbo dienas',
    pickup: 'Atsiėmimas „Dirvoje“, Dominikonų g. 11, Vilnius (nuo kitos „Dirvos“ darbo dienos)',
    submitPickup: 'Ikrai yra greitai gendantis maisto produktas, todėl atsiimti negrąžinami, nebent turi trūkumų. Užsakymą galėsite atsiimti „Dirvoje“, Dominikonų g. 11, Vilniuje, nuo kitos „Dirvos“ darbo dienos („Dirva“ dirba antradieniais–šeštadieniais 11:00–19:00, sekmadieniais 11:00–17:00, pirmadieniais nedirba). Atvykdami turėkite užsakymo numerį (pvz., užsakymo patvirtinimo laišką), kad „Dirvos“ darbuotojai galėtų patikrinti jūsų užsakymą.',
  },
};

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured' });
  // Open payments hold tins for up to 4 hours, so limit how many one visitor can start.
  if (await guard.over(req, 'checkout', { limit: 15, windowSec: 600 })) return res.status(429).json({ error: 'too_many' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  const lang = body && body.lang === 'lt' ? 'lt' : 'en';
  const pickup = body && body.delivery === 'pickup';
  const T = TEXT[lang];
  const items = body && Array.isArray(body.items) ? body.items : null;
  if (!items || items.length === 0 || items.length > 20) return res.status(400).json({ error: 'invalid_order' });

  const params = new URLSearchParams();
  const seen = new Set();
  let subtotal = 0;
  for (let i = 0; i < items.length; i++) {
    const id = String(items[i].id);
    const qty = Number(items[i].qty);
    const product = Object.prototype.hasOwnProperty.call(CATALOG, id) ? CATALOG[id] : null;
    if (!product || seen.has(id) || !Number.isInteger(qty) || qty < 1 || qty > 20) {
      return res.status(400).json({ error: 'invalid_order' });
    }
    seen.add(id);
    subtotal += product.cents * qty;
    params.append(`line_items[${i}][quantity]`, String(qty));
    params.append(`line_items[${i}][price_data][currency]`, 'eur');
    params.append(`line_items[${i}][price_data][unit_amount]`, String(product.cents));
    params.append(`line_items[${i}][price_data][product_data][name]`, productName(id, lang));
  }

  // Never sell more than is in stock. Open payments hold their tins until they expire (4 hours).
  try {
    const av = await stock.availability(key, { fresh: true });
    if (av) {
      const short = {};
      for (const it of items) {
        const left = Math.max(0, av.available[String(it.id)]);
        if (Number(it.qty) > left) short[String(it.id)] = left;
      }
      if (Object.keys(short).length) return res.status(409).json({ error: 'stock', available: short });
    }
  } catch (e) {
    console.error('stock check failed', e.message);
    return res.status(503).json({ error: 'stock_unavailable' });
  }
  params.append('metadata[items]', stock.encodeItems(items.map((it) => ({ id: String(it.id), qty: Number(it.qty) }))));
  params.append('metadata[lang]', lang);
  params.append('metadata[delivery]', pickup ? 'pickup' : 'dpd');
  // Marketing consent from the cookie banner: only then may the purchase be sent to Meta from the server.
  if (body && body.mk === true) {
    const ok = (v, max) => typeof v === 'string' && v.length <= max && /^[A-Za-z0-9._\-]+$/.test(v);
    params.append('metadata[mk]', '1');
    if (ok(body.fbp, 120)) params.append('metadata[fbp]', body.fbp);
    if (ok(body.fbc, 400)) params.append('metadata[fbc]', body.fbc);
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (ip && ip.length <= 45) params.append('metadata[ip]', ip);
    const ua = String(req.headers['user-agent'] || '').slice(0, 400);
    if (ua) params.append('metadata[ua]', ua);
  }
  params.append('locale', lang);
  // 4 hours: a customer interrupted on the payment page (often in the Facebook browser) can come back to it.
  params.append('expires_at', String(Math.floor(Date.now() / 1000) + 4 * 60 * 60));

  const fee = pickup || subtotal >= freeFromCents() ? 0 : shippingFeeCents() || 0;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const origin = `https://${host}`;

  params.append('mode', 'payment');
  // Payment methods are chosen in the Stripe Dashboard (Settings > Payment methods), not here.
  params.append('success_url', `${origin}/success.html?session_id={CHECKOUT_SESSION_ID}${lang === 'lt' ? '&lang=lt' : ''}${pickup ? '&pickup=1' : ''}`);
  params.append('cancel_url', `${origin}/${lang === 'lt' ? 'lt' : ''}#order`);
  params.append('phone_number_collection[enabled]', 'true');
  // Lost baskets: Stripe keeps a link back to an expired payment page; everyone who typed an email gets one
  // reminder with it (see _recovery.js). Note: consent_collection[promotions] ("send me offers") is NOT
  // available for Lithuanian Stripe accounts and makes Stripe refuse the whole payment page. Do not add it.
  params.append('after_expiration[recovery][enabled]', 'true');
  params.append('adaptive_pricing[enabled]', 'false');
  if (pickup) {
    // Pick-up at Dirva: no address and no courier note needed.
    params.append('custom_text[submit][message]', T.submitPickup);
    params.append('shipping_options[0][shipping_rate_data][display_name]', T.pickup);
  } else {
    params.append('shipping_address_collection[allowed_countries][0]', 'LT');
    // Optional note for the courier. 35 characters is what DPD prints on the label.
    params.append('custom_fields[0][key]', 'delivery_note');
    params.append('custom_fields[0][type]', 'text');
    params.append('custom_fields[0][label][type]', 'custom');
    params.append('custom_fields[0][label][custom]', T.note);
    params.append('custom_fields[0][optional]', 'true');
    params.append('custom_fields[0][text][maximum_length]', '35');
    // Shown right above the Pay button.
    params.append('custom_text[submit][message]', T.submit);
    params.append('shipping_options[0][shipping_rate_data][display_name]', T.shipping);
  }
  params.append('shipping_options[0][shipping_rate_data][type]', 'fixed_amount');
  params.append('shipping_options[0][shipping_rate_data][fixed_amount][amount]', String(fee));
  params.append('shipping_options[0][shipping_rate_data][fixed_amount][currency]', 'eur');

  try {
    const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const data = await r.json();
    if (!r.ok || !data.url) {
      console.error('Stripe error', r.status, data && data.error ? data.error.message : '');
      return res.status(502).json({ error: 'payment_unavailable' });
    }
    // Meta Conversions API: "InitiateCheckout" from the server too (marketing consent only), with the browser
    // pixel's event id so Meta counts it once. Waits at most 1.5 s and never blocks the payment page.
    if (body && body.mk === true) {
      const eid = typeof body.eid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.eid) ? body.eid : 'checkout-' + data.id;
      await metaCheckout(req, body, items, subtotal + fee, eid, origin, lang);
    }
    return res.status(200).json({ url: data.url });
  } catch (e) {
    console.error('Stripe request failed', e && e.message);
    return res.status(502).json({ error: 'payment_unavailable' });
  }
};
