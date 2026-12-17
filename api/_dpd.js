// DPD Lietuva integration: shipment, label and pickup for one paid order.
//
// DPD_MODE controls what happens (set in Vercel):
//   off   (default) nothing is sent to DPD
//   label           create the shipment and the label, but order no pickup (for testing)
//   full            shipment, label and a pickup request
// Pickups: the first order of a day books one pickup at the sender address; later orders
// that day are told to go with it. Orders after DPD_PICKUP_CUTOFF (Vilnius time) or on a
// weekend go to the next day DPD can collect (working days, not Mondays: Dirva is closed).

const BASE = process.env.DPD_API_BASE || 'https://esiunta.dpd.lt/api/v1';
const SERVICE = process.env.DPD_SERVICE_ALIAS || 'B2C Fresh Food';
const B2B_SERVICE = process.env.DPD_B2B_SERVICE_ALIAS || 'B2B Fresh Food'; // deliveries to businesses
const WEIGHT = Number(process.env.DPD_PARCEL_WEIGHT_KG || 2);
const CUTOFF = process.env.DPD_PICKUP_CUTOFF || '14:00';
const WINDOW_FROM = process.env.DPD_PICKUP_FROM || '12:00';
const WINDOW_TO = process.env.DPD_PICKUP_TO || '17:00';

// Only the number itself (the Vercel value may hold a name or a line break after it).
function cleanPhone(v) {
  const m = String(v || '').match(/\+?\d[\d ]{6,}\d/);
  return m ? m[0].replace(/\s+/g, '') : '';
}

// Parcels are handed to DPD at Dirva, Dominikonų g. 11, Vilnius (the fixed pickup place).
function sender() {
  return {
    name: process.env.DPD_SENDER_NAME || 'Farmers & Company (Dirva)',
    contactName: process.env.DPD_SENDER_CONTACT || String(process.env.DPD_SENDER_PHONE || '').replace(/\+?\d[\d ]{6,}\d/, '').trim().slice(0, 35) || 'Dirva',
    phone: cleanPhone(process.env.DPD_SENDER_PHONE),
    street: process.env.DPD_SENDER_STREET || 'Dominikonų g.', streetNo: process.env.DPD_SENDER_STREET_NO || '11',
    city: process.env.DPD_SENDER_CITY || 'Vilnius', postalCode: process.env.DPD_SENDER_POSTAL || '01131', country: 'LT',
  };
}

function mode() {
  const m = (process.env.DPD_MODE || 'off').toLowerCase();
  return m === 'label' || m === 'full' ? m : 'off';
}

async function dpd(path, method, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${process.env.DPD_API_TOKEN}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  if (!r.ok) throw new Error(`DPD ${method} ${path} ${r.status}: ${String(text).slice(0, 1500)}`); // long enough to show every validation error
  return data;
}

// Vilnius local date and time, independent of the server's time zone.
function vilniusNow(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Vilnius', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false,
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: parts.weekday };
}
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
function weekdayOf(isoDate) { return new Date(isoDate + 'T12:00:00Z').getUTCDay(); } // 0 = Sunday

// Lithuanian public holidays: DPD neither picks up nor delivers on them (DPD Fresh: delivered the next business day).
function easterSunday(y) { // Gregorian computus
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function isHoliday(isoDate) {
  const md = isoDate.slice(5);
  if (['01-01', '02-16', '03-11', '05-01', '06-24', '07-06', '08-15', '11-01', '11-02', '12-24', '12-25', '12-26'].includes(md)) return true;
  return addDays(easterSunday(Number(isoDate.slice(0, 4))), 1) === isoDate; // Easter Monday (Sundays are off anyway)
}
const isWorkingDay = (isoDate) => ![0, 6].includes(weekdayOf(isoDate)) && !isHoliday(isoDate);
// Days DPD may collect from Dirva: working days when Dirva is open. Dirva is closed on Mondays, so no one
// is there to hand over parcels (override with DPD_NO_PICKUP_WEEKDAYS, e.g. '' or '1,2'; 1 = Monday).
const NO_PICKUP = (process.env.DPD_NO_PICKUP_WEEKDAYS ?? '1').split(',').map((x) => x.trim()).filter(Boolean).map(Number);
const isPickupDay = (isoDate) => isWorkingDay(isoDate) && !NO_PICKUP.includes(weekdayOf(isoDate));

// When the parcel should be picked up.
function pickupPlan(now = vilniusNow()) {
  const working = isPickupDay(now.date);
  if (working && now.minutes < toMin(CUTOFF)) {
    // Earliest slot: at least 30 min from now, on a :00 or :30 mark, not before the window opens.
    const earliest = Math.max(toMin(WINDOW_FROM), Math.ceil((now.minutes + 30) / 30) * 30);
    if (earliest <= toMin(WINDOW_TO) - 60) return { date: now.date, from: fromMin(earliest), to: WINDOW_TO, sameDay: true };
  }
  let date = addDays(now.date, 1);
  while (!isPickupDay(date)) date = addDays(date, 1);
  return { date, from: WINDOW_FROM, to: WINDOW_TO, sameDay: false };
}

function fit(full, short) { return (full.length <= 35 ? full : String(short || full)).slice(0, 35); }

function cleanPostal(code) { return String(code || '').replace(/^LT-?/i, '').replace(/\s+/g, ''); }

function findShipment(data) {
  const list = Array.isArray(data) ? data : (data && (data.shipments || data.items || data.data)) || [data];
  const s = list[0] || {};
  const parcels = s.parcelNumbers || (s.parcels || []).map((p) => p.parcelNumber || p.number).filter(Boolean);
  return { id: s.id || s.uuid || s.shipmentId || null, parcel: (parcels && parcels[0]) || s.parcelNumber || null };
}

function trackingUrl(parcel) {
  return `https://www.dpdgroup.com/lt/mydpd/my-parcels/search?parcelNumber=${encodeURIComponent(parcel)}`;
}

// order: { ref, name, email, phone, address: { line1, line2, postal_code, city, country } }
// Fallback expiry date when the order gives none: today + DPD_DEFAULT_EXPIRY_DAYS (14) in Vilnius.
function defaultExpiry() {
  const days = Number(process.env.DPD_DEFAULT_EXPIRY_DAYS || 14);
  return addDays(vilniusNow().date, days);
}

async function createShipment(order) {
  const a = order.address || {};
  const body = [{
    senderAddress: (({ contactName, ...s }) => s)(sender()),
    receiverAddress: {
      name: order.name, email: order.email || undefined, phone: order.phone,
      // DPD allows 35 characters for street (street number and flat may be included).
      street: fit([a.line1, a.line2].filter(Boolean).join(', '), a.line1), city: a.city,
      contactInfo: order.note ? String(order.note).slice(0, 35) : undefined, postalCode: cleanPostal(a.postal_code), country: a.country || 'LT',
    },
    service: { serviceAlias: order.service || SERVICE },
    // Fresh Food services require the goods' expiry date on each parcel.
    parcels: [{ weight: WEIGHT, mpsReferences: [order.ref], expiryDate: order.expiryDate || defaultExpiry() }],
    shipmentReferences: [order.ref],
  }];
  const raw = await dpd('/shipments', 'POST', body);
  const s = findShipment(raw);
  if (!s.id) throw new Error('DPD shipment created but no id in the response: ' + JSON.stringify(raw).slice(0, 600));
  // DPD gives the parcel number when the label is made, so make it straight away.
  if (!s.parcel) {
    try { Object.assign(s, await ensureLabel(s.id)); } catch (e) { s.labelError = e.message.slice(0, 300); }
  }
  return s;
}

async function labelPdf(shipmentId) {
  const data = await dpd('/shipments/labels', 'POST', {
    shipmentIds: [shipmentId], parcelNumbers: [], offsetPosition: 0, downloadLabel: true, emailLabel: false, labelFormat: 'application/pdf', paperSize: process.env.DPD_LABEL_SIZE === 'A6' ? 'A6' : 'A4',
  });
  const pages = (data && data.pages) || [];
  // DPD returns a data URL (data:application/pdf;base64,…); keep only the base64 part.
  return pages.length && pages[0].binaryData ? String(pages[0].binaryData).replace(/^data:[^,]+,/, '') : null;
}

// The parcel number of a shipment (assigned when its label is made).
async function parcelFor(shipmentId) {
  for (const q of ['?ids=' + encodeURIComponent(shipmentId), '?limit=50']) {
    try {
      const d = await dpd('/shipments' + q, 'GET');
      const list = Array.isArray(d) ? d : (d && (d.items || d.data)) || [];
      const hit = list.find((x) => x && x.id === shipmentId);
      if (hit && hit.parcelNumbers && hit.parcelNumbers[0]) return hit.parcelNumbers[0];
      if (hit && hit.parcels && hit.parcels[0] && hit.parcels[0].parcelNumber) return hit.parcels[0].parcelNumber;
    } catch (e) { /* try the next form */ }
  }
  return null;
}
// Makes the label (base64 PDF) and reads the parcel number DPD then assigns.
async function ensureLabel(shipmentId) {
  const label = await labelPdf(shipmentId);
  const parcel = await parcelFor(shipmentId);
  return { label, parcel };
}

// Pickup slot from DPD's own time frames for the sender's postcode (they leave out weekends and public
// holidays, and give the allowed start/end times and the minimum window). Same day only before CUTOFF
// and at least 45 min ahead; never before WINDOW_FROM. Falls back to pickupPlan() if DPD can't be reached.
async function planPickup(now = vilniusNow()) {
  try {
    const d = await dpd(`/pickup-timeframes?country=LT&zip=${encodeURIComponent(sender().postalCode)}`, 'GET');
    for (const tf of (d && d.timeFrames) || []) {
      const t = tf.timeFramesDTO || {}; const min = Math.round((Number(t.minimalInterval) || 2.5) * 60);
      const today = tf.date === now.date;
      if (tf.date < now.date || !isPickupDay(tf.date) || (today && now.minutes >= toMin(CUTOFF))) continue;
      const froms = (t.timeFrameFrom || []).filter((f) => toMin(f) >= toMin(WINDOW_FROM) && (!today || toMin(f) >= now.minutes + 45));
      const tos = (t.timeFrameTo || []).slice().sort();
      for (const f of froms.sort()) {
        const ok = tos.filter((x) => toMin(x) - toMin(f) >= min);
        if (!ok.length) continue;
        const to = ok.includes(WINDOW_TO) ? WINDOW_TO : ok[0];
        return { date: tf.date, from: f, to, sameDay: today, source: 'dpd' };
      }
    }
  } catch (e) { console.error('DPD time frames failed', e.message); }
  return pickupPlan(now);
}

// A pickup already booked at the sender address on that date (by this site or by hand in the DPD portal).
async function pickupOn(date) {
  const d = await dpd(`/pickups?pickupDate=${date}&limit=50`, 'GET');
  const street = sender().street.split(' ')[0].toLowerCase();
  return ((d && d.pickups) || []).find((p) => p.pickupDate === date && String(p.address || '').toLowerCase().includes(street)) || null;
}

// Latest DPD status per parcel (one call for up to 30 parcels). Never fails the page.
async function trackStatuses(parcels) {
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

// The courier's time window of a DPD pickup, as "12:00-17:00". DPD's field names differ between endpoints,
// so look for fields whose names end in "From" / "To" (also one level down). Never guess from other times
// in the object (created/updated timestamps would give a wrong window): no match means no window.
function windowOf(p) {
  if (!p || typeof p !== 'object') return null;
  const hm = (v) => { const m = String(v || '').match(/^(?:\d{4}-\d{2}-\d{2}[T ])?(\d{1,2}:\d{2})/); return m ? m[1] : null; };
  const find = (o, re) => {
    for (const k of Object.keys(o)) if (re.test(k) && hm(o[k])) return hm(o[k]);
    for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k])) { const v = find(o[k], re); if (v) return v; }
    return null;
  };
  const f = find(p, /(^|time)from$|^from/i), t = find(p, /(^|time)to$|^to(time)?$/i);
  return f && t ? `${f}-${t}` : null;
}
async function pickupWindow(date) { return windowOf(await pickupOn(date)); }

// DPD's reply to a pickup order is logged and its id kept, so the order mail can show DPD's reference.
function pickupRef(r) { const x = Array.isArray(r) ? r[0] : (r && (r.data || r.items) ? [].concat(r.data || r.items)[0] : r); return (x && (x.id || x.uuid || x.pickupId || x.number || x.orderNumber)) || null; }
async function orderPickup(plan, shipmentId) {
  const r = await orderPickupRaw(plan, shipmentId);
  console.log('DPD pickup reply', JSON.stringify(r).slice(0, 800));
  let ref = pickupRef(r);
  // DPD's reply may not carry an id; the pickup list does, so look it up there as confirmation.
  if (!ref) { try { const p = await pickupOn(plan.date); ref = p && p.id; } catch (e) {} }
  return { raw: r, ref };
}
// DPD's live API rejected `shipmentUuids` (the 2023 PDF's name) on 15 Dec 2026: "The parcel field is
// required when none of shipment ids / delivery ids / pallets are present". So: send `shipmentIds`; if DPD
// still rejects the request, book the pickup by parcel count instead (always accepted per that message).
async function orderPickupRaw(plan, shipmentId) {
  const s = sender();
  const base = {
    pickupDate: plan.date, pickupTimeFrom: plan.from, pickupTimeTo: plan.to,
    address: { name: s.name, contactName: s.contactName, phone: s.phone, street: s.street, streetNo: s.streetNo, city: s.city, postalCode: s.postalCode, country: s.country },
  };
  try {
    return await dpd('/pickups', 'POST', Object.assign({}, base, { shipmentIds: [shipmentId] }));
  } catch (e) {
    if (!/ 422: /.test(e.message)) throw e;
    console.error('DPD pickup with shipmentIds rejected, retrying with parcel count', e.message);
    return dpd('/pickups', 'POST', Object.assign({}, base, { parcel: { count: 1, weight: Number(process.env.DPD_PARCEL_WEIGHT_KG || 2) } }));
  }
}

// One DPD pickup per day for shop and B2B orders together. A tiny marker file in Vercel Blob
// remembers that today's pickup is booked, so the next order (shop or B2B) goes with it.
function blob() { return require('@vercel/blob'); }
async function pickupMarked(date) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return false;
  const { blobs } = await blob().list({ prefix: 'dpd/pickup-' + date, token: process.env.BLOB_READ_WRITE_TOKEN });
  return blobs.length > 0;
}
async function markPickup(date) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return;
  await blob().put('dpd/pickup-' + date + '.txt', date, { access: 'public', token: process.env.BLOB_READ_WRITE_TOKEN, addRandomSuffix: true, contentType: 'text/plain' });
}
// Books today's (or the next working day's) pickup unless it is already booked. Returns { plan, pickup }.
async function bookPickupOnce(shipmentId) {
  if (mode() !== 'full') return { plan: pickupPlan(), pickup: 'off' };
  const plan = await planPickup();
  if (await pickupMarked(plan.date)) return { plan, pickup: 'existing' };
  const had = await pickupOn(plan.date).catch(() => null);
  if (had) { await markPickup(plan.date).catch(() => {}); return { plan, pickup: 'existing', pickupRef: had.id }; }
  const r = await orderPickup(plan, shipmentId);
  await markPickup(plan.date).catch(() => {});
  return { plan, pickup: 'booked', pickupRef: r.ref };
}

// Removes a shipment from the DPD list (the API has no other cancel). Without a pickup request no courier comes.
// The docs name an `ids` parameter but no example, so try the query form first, then the path form.
async function removeShipment(id) {
  try { await dpd('/shipments?ids=' + encodeURIComponent(id), 'DELETE'); return 'query'; }
  catch (e) { await dpd('/shipments/' + encodeURIComponent(id), 'DELETE'); return 'path'; }
}

module.exports = { isWorkingDay, isPickupDay, isHoliday, addDays, ensureLabel, parcelFor, B2B_SERVICE, removeShipment, mode, sender, pickupPlan, planPickup, pickupOn, createShipment, labelPdf, orderPickup, trackingUrl, vilniusNow, pickupMarked, markPickup, bookPickupOnce, windowOf, pickupWindow, trackStatuses };
