// Dirva's other orders: ones Steffen makes by hand (phone, shop, friends) and B2B orders sent from stock.
// Dirva gets a mail and an SMS for each, packs it, records which best-before date each tin came from
// (oldest pre-selected), and marks how it left: collected in Dirva, handed to DPD, or sent with a Bolt courier.
// Used by api/admin-stock.js (actions job_*). Shop (Stripe) orders are handled in admin-stock.js itself.
const db = require('./_db.js');
const stock = require('./_stock.js');
const DPD = require('./_dpd.js');
const mail = require('./_mail.js');
const SMS = require('./_sms.js');
const { CATALOG, STOCK_ITEMS } = require('./_shared.js');

const DIRVA_TO = () => (process.env.DIRVA_NOTIFY_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const short = (k) => String((STOCK_ITEMS[k] && STOCK_ITEMS[k].name) || k).replace(/^Antonius Caviar /, '');
const HOW = { pickup: 'Customer collects in Dirva', dpd: 'DPD', bolt: 'Bolt courier (Dirva books it)' };

// ---- One list for Dirva: both kinds of order in the same shape ----
function manualView(r, picks) {
  return {
    kind: 'manual', id: r.id, ref: r.ref, created: Date.parse(r.created_at), name: r.customer_name, phone: r.phone || '', email: r.email || '',
    address: [r.street, [r.postal_code, r.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    delivery: r.delivery, note: r.note || '', payment: r.payment || '', total: r.total_cents,
    items: (r.lines || []).map((l) => ({ id: l.product_id, name: short(l.product_id), qty: l.qty })),
    status: r.status, packed: r.packed_at, shipped: r.shipped_at, done: r.done_at,
    parcel: r.dpd_parcel || null, shipment: r.dpd_shipment || null, pickupDate: r.dpd_pickup_date || null, pickupWindow: r.dpd_pickup_window || null,
    track: r.dpd_parcel ? DPD.trackingUrl(r.dpd_parcel) : null, picks: picks[r.ref] || [],
  };
}
function b2bView(o, picks) {
  const s = (o.b2b_shipments || []).find((x) => x.no === 1) || {};
  const lines = (o.b2b_order_lines || []).filter((l) => !l.made_to_order && STOCK_ITEMS[l.product_id]);
  const c = o.b2b_customers || {};
  let st = 'new', shipped = null, done = null;
  if (o.status === 'cancelled') st = 'cancelled';
  else if (o.delivery === 'pickup' && s.status === 'collected') { st = 'done'; done = s.shipped_at; }
  else if (o.delivery === 'bolt' && s.status === 'shipped') { st = 'shipped'; shipped = s.shipped_at; }
  else if (o.delivery === 'dpd' && s.handed_at) { st = 'shipped'; shipped = s.handed_at; }
  else if (o.packed_at) st = 'packed';
  return {
    kind: 'b2b', id: o.id, ref: o.ref, created: Date.parse(o.created_at), name: o.ship_name || c.company || '', phone: o.ship_phone || c.phone || '', email: c.email || '',
    address: [o.ship_street, [o.ship_postal_code, o.ship_city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    delivery: o.delivery, note: [o.po_ref ? 'Customer ref ' + o.po_ref : '', o.note || ''].filter(Boolean).join(' · '), payment: 'Invoice (B2B)', total: null,
    items: lines.map((l) => ({ id: l.product_id, name: short(l.product_id), qty: l.qty })),
    status: st, packed: o.packed_at, shipped, done, parcel: s.dpd_parcel || null, shipment: s.dpd_shipment || null, pickupDate: null,
    track: s.dpd_parcel ? DPD.trackingUrl(s.dpd_parcel) : null, picks: picks[o.ref] || [],
  };
}

async function list() {
  const since = new Date(Date.now() - 60 * 86400000).toISOString();
  const [manual, b2b, pk] = await Promise.all([
    db.rest(`manual_orders?select=*&created_at=gte.${db.q(since)}&order=created_at.desc&limit=200`),
    db.rest(`b2b_orders?select=*,b2b_order_lines(*),b2b_shipments(*),b2b_customers(company,email,phone)&created_at=gte.${db.q(since)}&status=neq.cancelled&order=created_at.desc&limit=200`),
    db.rest(`stock_picks?select=order_ref,product_id,best_before,qty&created_at=gte.${db.q(since)}`),
  ]);
  const picks = {};
  for (const p of pk || []) (picks[p.order_ref] = picks[p.order_ref] || []).push({ id: p.product_id, date: p.best_before, qty: p.qty });
  const out = (manual || []).map((r) => manualView(r, picks)).concat((b2b || []).map((o) => b2bView(o, picks)).filter((o) => o.items.length));
  out.sort((a, b) => b.created - a.created);
  // Best-before dates on the shelf now, oldest first, for the packing form.
  let shelf = {};
  try {
    const av = await stock.availability(process.env.STRIPE_SECRET_KEY || null, { fresh: true });
    if (av) for (const k of Object.keys(av.batches || {})) {
      shelf[k] = stock.remainingBatches(av.batches[k], av.taken[k], (av.picks || {})[k]).filter((b) => b.qty > 0);
    }
  } catch (e) { console.error('shelf dates failed', e.message); }
  return { jobs: out, shelf };
}

// ---- Steffen creates an order by hand ----
async function createManual(b) {
  b = b || {};
  const delivery = ['pickup', 'dpd', 'bolt'].includes(b.delivery) ? b.delivery : null;
  const name = str(b.name, 80);
  if (!delivery || name.length < 2) return { code: 400, body: { error: 'missing' } };
  const street = str(b.street, 80), postal = str(b.postal_code, 12), city = str(b.city, 40), phone = str(b.phone, 30);
  if (delivery !== 'pickup' && !(street && city)) return { code: 400, body: { error: 'no_address' } };
  if (delivery !== 'pickup' && !phone) return { code: 400, body: { error: 'no_phone' } };
  if (delivery === 'dpd' && !postal) return { code: 400, body: { error: 'no_address' } };
  if (delivery === 'dpd' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(str(b.email, 120))) return { code: 400, body: { error: 'no_email' } };
  const lines = []; const seen = new Set();
  for (const it of Array.isArray(b.items) ? b.items.slice(0, 20) : []) {
    const id = String(it.id), qty = Number(it.qty);
    if (!STOCK_ITEMS[id] || seen.has(id) || !Number.isInteger(qty) || qty < 1 || qty > 200) return { code: 400, body: { error: 'invalid_items' } };
    seen.add(id); lines.push({ product_id: id, qty });
  }
  if (!lines.length) return { code: 400, body: { error: 'invalid_items' } };
  // Only what is on the shelf can be ordered by hand.
  const av = await stock.availability(process.env.STRIPE_SECRET_KEY || null, { fresh: true });
  if (av) {
    const shortOf = {};
    for (const l of lines) if ((av.available[l.product_id] || 0) < l.qty) shortOf[l.product_id] = Math.max(0, av.available[l.product_id] || 0);
    if (Object.keys(shortOf).length) return { code: 409, body: { error: 'stock', available: shortOf } };
  }
  const total = b.total === '' || b.total == null ? null : Math.round(Number(String(b.total).replace(',', '.')) * 100);
  const row = (await db.rest('manual_orders', { method: 'POST', body: {
    customer_name: name, phone, email: str(b.email, 120), street, postal_code: postal, city, delivery,
    note: str(b.note, 300), lines, total_cents: Number.isFinite(total) && total >= 0 ? total : null, payment: str(b.payment, 60),
  } }))[0];

  // DPD: shipment, label and courier straight away, as for shop orders.
  let d = null;
  if (delivery === 'dpd' && DPD.mode() !== 'off' && process.env.DPD_API_TOKEN) {
    d = {};
    try {
      const s = await DPD.createShipment({ ref: row.ref, name, email: row.email || undefined, phone, note: row.note, address: { line1: street, postal_code: postal, city, country: 'LT' } });
      d.parcel = s.parcel || null; d.label = s.label || null;
      const patch = { dpd_shipment: s.id, dpd_parcel: s.parcel || null };
      try {
        const p = await DPD.bookPickupOnce(s.id); d.plan = p.plan; d.pickup = p.pickup;
        if (p.pickup === 'off') { d.plan = { date: require('./_fresh.js').pickupDate() }; d.pickup = 'fresh'; patch.dpd_pickup_date = d.plan.date; patch.dpd_pickup_window = 'fresh'; }
        else if (p.plan) { patch.dpd_pickup_date = p.plan.date; patch.dpd_pickup_window = `${p.plan.from}-${p.plan.to}`; }
      }
      catch (e) { d.pickup = 'failed'; console.error('manual order pickup', e.message); }
      await db.rest(`manual_orders?id=eq.${row.id}`, { method: 'PATCH', body: patch, prefer: 'return=minimal' });
      Object.assign(row, patch);
    } catch (e) { d.error = e.message.slice(0, 200); console.error('manual order DPD failed', e.message); }
  }
  await notifyDirva(manualView(row, {}), d);
  return { code: 200, body: { ok: true, ref: row.ref, parcel: d && d.parcel, dpdError: d && d.error, pickup: d && d.pickup } };
}

// ---- Mail and SMS to Dirva (no prices) ----
function dirvaHtml(j, d) {
  const e = mail.esc;
  let how = '';
  if (j.delivery === 'pickup') how = mail.box('#f6e7b0', `<strong>The customer collects in Dirva.</strong> Pack it, keep it in the fridge marked <strong>${e(j.ref)}</strong> and <strong>${e(j.name)}</strong>.`);
  else if (j.delivery === 'bolt') how = mail.box('#f6e7b0', `<strong>Send with a Bolt courier.</strong> Pack it chilled with cold packs (a gel bag, or a styrofoam box for bigger orders), marked ${e(j.ref)}. Book a Bolt courier on Dirva's Bolt account (Farmers &amp; Company pays for the trips afterwards) to <strong>${e(j.address)}</strong>. Enter <strong>${e(j.name)}, ${e(j.phone)}</strong> as the recipient, so the customer gets Bolt's SMS with tracking.`);
  else if (d && d.error) how = mail.box('#f3c9bf', `<strong>The DPD shipment could not be created.</strong> Steffen has been told. Do not send it until it is sorted.`);
  else how = mail.box('#dff0e4', `<strong>DPD${j.parcel ? `, parcel ${e(j.parcel)}` : ''}.</strong> ${d && d.label ? 'The label is attached. ' : 'Download the label in the order list. '}${d && d.plan && (d.pickup === 'booked' || d.pickup === 'existing') ? `Courier pickup ${e(d.plan.date)}, ${e(d.plan.from)}–${e(d.plan.to)}.` : d && d.pickup === 'fresh' && d.plan ? `<strong>Ready for DPD Fresh pickup on ${e(require('./_fresh.js').dayText(d.plan.date, 'en'))}.</strong> Pack it with ice packs, put the label on and keep it in the fridge until the courier comes.` : 'Pack it with ice packs, put the label on and keep it in the fridge until the DPD Fresh courier comes.'}`);
  return mail.shell(`<h1 style="margin:0 0 14px;font-size:22px">${j.kind === 'b2b' ? 'B2B order' : 'New order'} ${e(j.ref)}: ${e(HOW[j.delivery])}</h1>
${how}
<p style="margin:0 0 6px"><strong>Pack:</strong><br>${j.items.map((i) => `${e(i.qty)} × ${e(i.name)}`).join('<br>')}</p>
<p style="margin:0 0 6px">For: ${e(j.name)}${j.phone ? ' · ' + e(j.phone) : ''}${j.delivery !== 'pickup' && j.address ? '<br>' + e(j.address) : ''}${j.note ? `<br><strong>Note: ${e(j.note)}</strong>` : ''}</p>
<p style="margin:12px 0 0">When you pack it, choose the best-before date of the tins in the order list. The oldest date is chosen for you.</p>
${mail.button(mail.SITE + '/dirva', 'Open the Dirva order list')}`);
}
function smsText(j, d) {
  const items = j.items.map((i) => `${SMS.shortItem(i.name)} x${i.qty}`).join(', ');
  const how = j.delivery === 'pickup' ? 'Atsiims parduotuveje.' : j.delivery === 'bolt' ? 'Siusti su Bolt kurjeriu.' :
    d && d.plan && (d.pickup === 'booked' || d.pickup === 'existing') ? `DPD kurjeris ${d.plan.date.slice(5).replace('-', '.')} ${d.plan.from}-${d.plan.to}.` :
    d && d.pickup === 'fresh' && d.plan ? `DPD Fresh kurjeris ${d.plan.date.slice(5).replace('-', '.')}. Paruoskite siunta, laikykite saldytuve.` : 'DPD Fresh siunta: laikykite saldytuve.';
  const site = (process.env.SITE_URL || 'https://caviar.farmersandcompany.lt').replace(/^https?:\/\//, '');
  return `Naujas uzsakymas ${j.ref}: ${items}. ${how} ${site}/dirva`.normalize('NFD').replace(/[̀-ͯ]/g, '');
}
async function notifyDirva(j, d) {
  const to = DIRVA_TO();
  const jobs = [];
  if (to.length) jobs.push(mail.send(`job-${j.ref}-dirva`, { to, cc: [mail.NOTIFY_TO], subject: `${j.kind === 'b2b' ? 'B2B order' : 'New order'} ${j.ref}: ${HOW[j.delivery]}`, html: dirvaHtml(j, d),
    attachments: d && d.label ? [{ filename: `DPD-label-${j.ref}.pdf`, content: d.label }] : undefined }).catch((e) => console.error('job Dirva mail failed', e.message)));
  if (d && d.pickup === 'fresh' && d.plan && j.parcel) {
    const F = require('./_fresh.js');
    jobs.push(mail.send(`job-${j.ref}-fresh-form`, { to: [mail.NOTIFY_TO], subject: `Order DPD Fresh pickup for ${j.ref}: ${F.dayText(d.plan.date, 'en')}`,
      html: mail.shell(`<h1 style="margin:0 0 14px;font-size:22px">DPD Fresh pickup for ${mail.esc(j.ref)}</h1>${F.formHtml(mail.esc, { date: d.plan.date, parcels: [j.parcel], ref: j.ref, contactEmail: mail.NOTIFY_TO })}`) })
      .catch((e) => console.error('fresh form mail failed', e.message)));
  }
  if (SMS.configured()) jobs.push(SMS.send(smsText(j, d)).then((r) => console.log('job Dirva SMS', j.ref, JSON.stringify(r))).catch((e) => console.error('job Dirva SMS failed', e.message)));
  await Promise.all(jobs);
}

// ---- Dirva's steps ----
async function loadJob(kind, id) {
  if (kind === 'manual') { const r = await db.rest(`manual_orders?select=*&id=eq.${Number(id) || 0}`); return r && r[0] ? manualView(r[0], {}) : null; }
  if (kind === 'b2b') { const r = await db.rest(`b2b_orders?select=*,b2b_order_lines(*),b2b_shipments(*),b2b_customers(*)&id=eq.${Number(id) || 0}`); return r && r[0] ? Object.assign(b2bView(r[0], {}), { raw: r[0] }) : null; }
  return null;
}

// Packing: one or more best-before dates per product; together they must make up the ordered number.
async function pack(b, who) {
  const j = await loadJob(b.kind, b.id);
  if (!j || j.status === 'cancelled') return { code: 404, body: { error: 'not_found' } };
  const want = {}; for (const i of j.items) want[i.id] = (want[i.id] || 0) + i.qty;
  const got = {}; const rows = [];
  for (const p of Array.isArray(b.picks) ? b.picks.slice(0, 60) : []) {
    const qty = Number(p.qty), date = String(p.date || '');
    if (!want[p.id] || !isDate(date) || !Number.isInteger(qty) || qty < 1) return { code: 400, body: { error: 'invalid_picks' } };
    got[p.id] = (got[p.id] || 0) + qty;
    rows.push({ source: j.kind, order_ref: j.ref, order_created_at: new Date(j.created).toISOString(), product_id: p.id, best_before: date, qty, picked_by: who });
  }
  for (const k of Object.keys(want)) if (got[k] !== want[k]) return { code: 400, body: { error: 'count_mismatch', product: k, want: want[k], got: got[k] || 0 } };
  await db.rest(`stock_picks?order_ref=eq.${db.q(j.ref)}`, { method: 'DELETE', prefer: 'return=minimal' });
  await db.rest('stock_picks', { method: 'POST', body: rows, prefer: 'return=minimal' });
  const now = new Date().toISOString();
  if (j.kind === 'manual') await db.rest(`manual_orders?id=eq.${j.id}`, { method: 'PATCH', body: { packed_at: now, status: j.status === 'new' ? 'packed' : j.status }, prefer: 'return=minimal' });
  else {
    await db.rest(`b2b_orders?id=eq.${j.id}`, { method: 'PATCH', body: { packed_at: now }, prefer: 'return=minimal' });
    // B2B pickup: packed in Dirva means ready to collect, so the customer is told (once).
    const s = (j.raw.b2b_shipments || []).find((x) => x.no === 1);
    if (j.delivery === 'pickup' && s && s.status === 'pending') {
      await db.rest(`b2b_shipments?id=eq.${s.id}`, { method: 'PATCH', body: { status: 'ready' }, prefer: 'return=minimal' });
      await db.rest(`b2b_orders?id=eq.${j.id}`, { method: 'PATCH', body: { status: 'ready' }, prefer: 'return=minimal' });
      const c = j.raw.b2b_customers || {};
      const lines = (j.raw.b2b_order_lines || []).filter((l) => (l.shipment_no || 1) === 1);
      const m = require('./_b2bmail.js').readyMail(j.raw, lines, c);
      if (c.email) await mail.send(`b2b-ready-${j.ref}-1`, { to: [c.email], subject: m.subject, html: m.html }).catch((e) => console.error('b2b ready mail', e.message));
    }
  }
  return { code: 200, body: { ok: true } };
}
async function unpack(b) {
  const j = await loadJob(b.kind, b.id);
  if (!j) return { code: 404, body: { error: 'not_found' } };
  if (j.status === 'shipped' || j.status === 'done') return { code: 409, body: { error: 'already_out' } };
  await db.rest(`stock_picks?order_ref=eq.${db.q(j.ref)}`, { method: 'DELETE', prefer: 'return=minimal' });
  if (j.kind === 'manual') await db.rest(`manual_orders?id=eq.${j.id}`, { method: 'PATCH', body: { packed_at: null, status: 'new' }, prefer: 'return=minimal' });
  else {
    await db.rest(`b2b_orders?id=eq.${j.id}`, { method: 'PATCH', body: { packed_at: null }, prefer: 'return=minimal' });
    await db.rest(`b2b_shipments?order_id=eq.${j.id}&no=eq.1&status=eq.ready`, { method: 'PATCH', body: { status: 'pending' }, prefer: 'return=minimal' });
  }
  return { code: 200, body: { ok: true } };
}

// How it left Dirva: 'collected' (pickup), 'handed_dpd', 'bolt_sent'; undo with b.undo.
async function step(b) {
  const j = await loadJob(b.kind, b.id);
  if (!j || j.status === 'cancelled') return { code: 404, body: { error: 'not_found' } };
  const ok = { pickup: ['collected'], dpd: ['handed_dpd'], bolt: ['bolt_sent'] }[j.delivery] || [];
  if (!ok.includes(b.step)) return { code: 400, body: { error: 'invalid' } };
  if (!j.packed && !b.undo) return { code: 409, body: { error: 'not_packed' } };
  const now = new Date().toISOString();
  if (j.kind === 'manual') {
    const body = b.undo ? { status: 'packed', shipped_at: null, done_at: null }
      : b.step === 'collected' ? { status: 'done', done_at: now } : { status: 'shipped', shipped_at: now };
    await db.rest(`manual_orders?id=eq.${j.id}`, { method: 'PATCH', body, prefer: 'return=minimal' });
  } else {
    const s = (j.raw.b2b_shipments || []).find((x) => x.no === 1);
    if (!s) return { code: 409, body: { error: 'no_shipment' } };
    const body = b.undo ? (j.delivery === 'dpd' ? { handed_at: null } : { status: j.delivery === 'pickup' ? 'ready' : 'pending', shipped_at: null })
      : b.step === 'handed_dpd' ? { handed_at: now } : { status: b.step === 'collected' ? 'collected' : 'shipped', shipped_at: now };
    await db.rest(`b2b_shipments?id=eq.${s.id}`, { method: 'PATCH', body, prefer: 'return=minimal' });
    const all = await db.rest(`b2b_shipments?select=status&order_id=eq.${j.id}`);
    const doneAll = (all || []).every((x) => x.status === 'shipped' || x.status === 'collected');
    if (b.undo && j.delivery !== 'dpd') await db.rest(`b2b_orders?id=eq.${j.id}&status=in.(shipped,done)`, { method: 'PATCH', body: { status: j.delivery === 'pickup' ? 'ready' : 'new' }, prefer: 'return=minimal' });
    else if (!b.undo && doneAll) await db.rest(`b2b_orders?id=eq.${j.id}`, { method: 'PATCH', body: { status: j.delivery === 'dpd' ? 'shipped' : 'done' }, prefer: 'return=minimal' });
  }
  return { code: 200, body: { ok: true } };
}

// DPD label (PDF, base64) and courier booking for a job's parcel, like for shop orders.
async function label(b) {
  const j = await loadJob(b.kind, b.id);
  if (!j || !j.shipment) return { code: 400, body: { error: 'no_shipment' } };
  try {
    const r = await DPD.ensureLabel(j.shipment);
    if (r.parcel && !j.parcel && j.kind === 'manual') await db.rest(`manual_orders?id=eq.${j.id}`, { method: 'PATCH', body: { dpd_parcel: r.parcel }, prefer: 'return=minimal' });
    return { code: 200, body: { ok: true, label: r.label, parcel: r.parcel } };
  } catch (e) { console.error('job label failed', e.message); return { code: 502, body: { error: 'dpd_failed' } }; }
}
async function courier(b) {
  if (DPD.mode() !== 'full') return { code: 409, body: { error: 'fresh_manual' } };
  const j = await loadJob(b.kind, b.id);
  if (!j || !j.shipment) return { code: 400, body: { error: 'no_shipment' } };
  try {
    const p = await DPD.bookPickupOnce(j.shipment);
    if (j.kind === 'manual' && p.plan && p.pickup !== 'off') await db.rest(`manual_orders?id=eq.${j.id}`, { method: 'PATCH', body: { dpd_pickup_date: p.plan.date, dpd_pickup_window: `${p.plan.from}-${p.plan.to}` }, prefer: 'return=minimal' });
    return { code: 200, body: { ok: true, existing: p.pickup === 'existing', date: p.plan && p.plan.date, from: p.plan && p.plan.from, to: p.plan && p.plan.to } };
  } catch (e) { console.error('job courier failed', e.message); return { code: 502, body: { error: 'dpd_failed' } }; }
}

// Steffen cancels a hand-made order (tins go back to stock, picks removed).
async function cancel(b) {
  const id = Number(b.id) || 0;
  const r = await db.rest(`manual_orders?select=ref&id=eq.${id}`);
  if (!r || !r[0]) return { code: 404, body: { error: 'not_found' } };
  await db.rest(`stock_picks?order_ref=eq.${db.q(r[0].ref)}`, { method: 'DELETE', prefer: 'return=minimal' });
  await db.rest(`manual_orders?id=eq.${id}`, { method: 'PATCH', body: { status: 'cancelled' }, prefer: 'return=minimal' });
  return { code: 200, body: { ok: true } };
}

// Products that can be ordered by hand, with what is on the shelf now.
async function products() {
  let av = null;
  try { av = await stock.availability(process.env.STRIPE_SECRET_KEY || null, { fresh: true }); } catch (e) {}
  return Object.keys(STOCK_ITEMS).map((k) => ({ id: k, name: short(k), cents: CATALOG[k] ? CATALOG[k].cents : null, available: av ? Math.max(0, av.available[k] || 0) : null }))
    .filter((p) => p.available === null || p.available > 0);
}

module.exports = { list, createManual, notifyDirva, b2bView, pack, unpack, step, cancel, products, label, courier, HOW };
