// Afternoon check (cron 17:20 Vilnius), plus hand/B2B orders Dirva has not finished. DPD parcels whose courier pickup was due today (or earlier) that
// DPD has not scanned and Dirva has not marked "Handed to DPD". Dirva gets a mail (Steffen in copy) and an
// SMS asking them to call DPD. Shop (Stripe), hand orders and B2B orders are all checked. Reads only.
const DPD = require('./_dpd.js');
const mail = require('./_mail.js');
const SMS = require('./_sms.js');
const db = require('./_db.js');

const DPD_PHONE = process.env.DPD_PHONE || '8 700 55 700';
const DIRVA_TO = () => (process.env.DIRVA_NOTIFY_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
const noScan = (st) => !st || st.text === 'No scan yet';

async function stripeGet(path, key) {
  const r = await fetch('https://api.stripe.com/v1/' + path, { headers: { Authorization: 'Bearer ' + key } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('stripe ' + r.status);
  return d;
}

// Every DPD parcel that should have been collected by now and is not marked as handed over.
async function due(key) {
  const today = DPD.vilniusNow().date;
  const out = [];
  // Shop orders, last 10 days.
  if (key) {
    const since = Math.floor(Date.now() / 1000) - 10 * 86400;
    let after = null;
    for (let i = 0; i < 5; i++) {
      const d = await stripeGet(`checkout/sessions?limit=100&created[gte]=${since}${after ? '&starting_after=' + after : ''}`, key);
      for (const s of d.data || []) {
        const m = s.metadata || {};
        if (s.payment_status !== 'paid' || m.delivery === 'pickup' || !m.dpd_parcel || m.handed_over_at || m.dpd_cancelled) continue;
        const date = m.dpd_pickup_date || DPD.pickupPlan(DPD.vilniusNow(new Date(s.created * 1000))).date;
        if (date <= today) out.push({ ref: s.id.slice(-8).toUpperCase(), parcel: m.dpd_parcel, date, window: m.dpd_pickup_window || null });
      }
      if (!d.has_more || !(d.data || []).length) break;
      after = d.data[d.data.length - 1].id;
    }
  }
  if (db.enabled()) {
    const iso = new Date(Date.now() - 10 * 86400000).toISOString();
    // Hand orders.
    try {
      const rows = await db.rest(`manual_orders?select=ref,dpd_parcel,dpd_pickup_date,dpd_pickup_window,created_at&delivery=eq.dpd&status=in.(new,packed)&created_at=gte.${db.q(iso)}`);
      for (const r of rows || []) {
        if (!r.dpd_parcel) continue;
        const date = r.dpd_pickup_date || DPD.pickupPlan(DPD.vilniusNow(new Date(r.created_at))).date;
        if (date <= today) out.push({ ref: r.ref, parcel: r.dpd_parcel, date, window: r.dpd_pickup_window || null });
      }
    } catch (e) { console.error('dpd watch: hand orders', e.message.slice(0, 200)); }
    // B2B orders (their shipments have no stored pickup date: use the plan from the order time).
    try {
      const rows = await db.rest(`b2b_shipments?select=dpd_parcel,handed_at,status,b2b_orders(ref,created_at,status,delivery)&dpd_parcel=not.is.null&handed_at=is.null`);
      for (const r of rows || []) {
        const o = r.b2b_orders || {};
        if (o.delivery !== 'dpd' || o.status === 'cancelled' || r.status === 'cancelled' || !o.created_at || o.created_at < iso) continue;
        const date = DPD.pickupPlan(DPD.vilniusNow(new Date(o.created_at))).date;
        if (date <= today) out.push({ ref: o.ref, parcel: r.dpd_parcel, date, window: null });
      }
    } catch (e) { console.error('dpd watch: b2b', e.message.slice(0, 200)); }
  }
  // Keep only parcels DPD has not scanned at all.
  const st = out.length ? await DPD.trackStatuses(out.map((x) => x.parcel)) : {};
  return out.filter((x) => noScan(st[x.parcel]));
}

// Hand orders and B2B orders from the shelf that Dirva has not finished: not packed (no best-before dates
// recorded) 2 hours after the order, or a Bolt order packed but not marked as sent by the next day.
async function openJobs() {
  if (!db.enabled()) return [];
  const out = [];
  const twoH = new Date(Date.now() - 2 * 3600000).toISOString(), old = new Date(Date.now() - 14 * 86400000).toISOString();
  const today = DPD.vilniusNow().date;
  try {
    const rows = await db.rest(`manual_orders?select=ref,delivery,status,created_at,packed_at&status=in.(new,packed)&created_at=gte.${db.q(old)}`);
    for (const r of rows || []) {
      if (r.status === 'new' && r.created_at < twoH) out.push({ ref: r.ref, what: 'pack it and choose the best-before dates' });
      else if (r.status === 'packed' && r.delivery === 'bolt' && DPD.vilniusNow(new Date(r.created_at)).date < today) out.push({ ref: r.ref, what: 'book the Bolt courier, then press "Sent with Bolt"' });
    }
  } catch (e) { console.error('dpd watch: open hand orders', e.message.slice(0, 200)); }
  try {
    const rows = await db.rest(`b2b_orders?select=ref,created_at,packed_at,status,b2b_order_lines(made_to_order,shipment_no)&packed_at=is.null&status=in.(new,waiting,ready,shipped)&created_at=gte.${db.q(old)}&created_at=lt.${db.q(twoH)}`);
    for (const o of rows || []) if ((o.b2b_order_lines || []).some((l) => !l.made_to_order && (l.shipment_no || 1) === 1)) out.push({ ref: o.ref, what: 'pack it and choose the best-before dates' });
  } catch (e) { console.error('dpd watch: open b2b', e.message.slice(0, 200)); }
  return out;
}

function html(list, today, jobs) {
  const e = mail.esc;
  const rows = list.map((x) => `<tr><td style="padding:6px 10px 6px 0"><strong>${e(x.ref)}</strong></td><td style="padding:6px 10px 6px 0">${e(x.parcel)}</td><td style="padding:6px 0">${x.date === today ? 'today' : e(x.date)}${x.window ? ', ' + e(x.window.replace('-', '–')) : ''}</td></tr>`).join('');
  const jobPart = jobs.length ? `<h2 style="margin:18px 0 8px;font-size:18px">Orders to finish in the Dirva order list</h2>
<p style="margin:0 0 6px">${jobs.map((j) => `<strong>${e(j.ref)}</strong>: ${e(j.what)}`).join('<br>')}</p>
<p style="margin:0 0 6px">This keeps the stock right, so the oldest tins go first.</p>` : '';
  if (!list.length) return mail.shell(`<h1 style="margin:0 0 14px;font-size:22px">Orders to finish</h1>${jobPart}${mail.button(mail.SITE + '/dirva', 'Open the Dirva order list')}`);
  return mail.shell(`<h1 style="margin:0 0 14px;font-size:22px">DPD has not collected ${list.length === 1 ? '1 parcel' : list.length + ' parcels'}</h1>
${mail.box('#f6e7b0', `<strong>Please call DPD on ${e(DPD_PHONE)} now.</strong> Say that a courier pickup was booked at Dirva, Dominikonų g. 11, Vilnius, give the parcel numbers below, and ask when the courier comes. If they cannot come today, ask for tomorrow morning.`)}
<table style="border-collapse:collapse;font-size:15px;margin:0 0 12px"><tr><th align="left" style="padding:0 10px 4px 0">Order</th><th align="left" style="padding:0 10px 4px 0">DPD parcel</th><th align="left" style="padding:0 0 4px">Pickup was due</th></tr>${rows}</table>
<p style="margin:0 0 6px">Keep the parcels in the fridge until the courier comes.</p>
<p style="margin:0 0 6px">If the courier did take a parcel, press <strong>"Handed to DPD"</strong> on it in the order list. Then this reminder stops for it.</p>
${jobPart}
${mail.button(mail.SITE + '/dirva', 'Open the Dirva order list')}`);
}

async function run(key) {
  const today = DPD.vilniusNow().date;
  // Without automatic courier booking (DPD_MODE=label, DPD Fresh arranged by hand) there is no pickup date to check.
  const list = DPD.mode() === 'full' ? await due(key) : [];
  const jobs = await openJobs();
  if (!list.length && !jobs.length) return { due: 0, open: 0 };
  const to = DIRVA_TO();
  const subject = list.length ? `DPD has not collected ${list.length === 1 ? 'parcel ' + list[0].ref : list.length + ' parcels'}: please call DPD` : `${jobs.length === 1 ? 'Order ' + jobs[0].ref : jobs.length + ' orders'} to finish in the Dirva order list`;
  const sends = [];
  if (to.length) sends.push(mail.send(`dpdwatch-${today}`, { to, cc: [mail.NOTIFY_TO], subject, html: html(list, today, jobs) })
    .catch((e) => console.error('dpd watch mail failed', e.message)));
  if (SMS.configured()) {
    const parts = [];
    if (list.length) {
      const one = list.length === 1;
      parts.push(`DPD kurjeris dar nepaeme ${one ? 'siuntos' : 'siuntu'} ${list.map((x) => x.ref).join(', ')}. Paskambinkite DPD ${DPD_PHONE}. ${one ? 'Siunta laikykite' : 'Siuntas laikykite'} saldytuve.`);
    }
    if (jobs.length) parts.push(`Uzbaikite ${jobs.length === 1 ? 'uzsakyma' : 'uzsakymus'} ${jobs.map((j) => j.ref).join(', ')} sarase: caviar.farmersandcompany.lt/dirva`);
    sends.push(SMS.send(parts.join(' ')).then((r) => console.log('dpd watch SMS', JSON.stringify(r))).catch((e) => console.error('dpd watch SMS failed', e.message)));
  }
  await Promise.all(sends);
  return { due: list.length, refs: list.map((x) => x.ref), open: jobs.map((j) => j.ref) };
}

module.exports = { run, due, openJobs };
