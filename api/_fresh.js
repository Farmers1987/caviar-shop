// DPD Fresh pickups are ordered by hand with DPD's web form (it has a reCAPTCHA, so it cannot be sent
// automatically). This works out the earliest pickup day by DPD's rule and gives Steffen the form's fields
// ready to copy. Rule (DPD Fresh, Dec 2026): form sent before 13:00 on a working day -> pickup the next working
// day (date in the notes); later -> two working days after. Only days Dirva is open (DPD.isPickupDay).
const DPD = require('./_dpd.js');

const FORM_URL = 'https://www.dpd.com/lt/lt/dpdfresh/kurjerio-iskvietimas-dpd-fresh/';
const PAYER_ID = process.env.DPD_FRESH_PAYER_ID || '6257569';
const CUTOFF_MIN = 13 * 60;

function nextWorkingDay(date) { let d = DPD.addDays(date, 1); while (!DPD.isWorkingDay(d)) d = DPD.addDays(d, 1); return d; }

// Earliest DPD Fresh pickup if Steffen sends the form as soon as he can after the order.
function pickupDate(now = DPD.vilniusNow()) {
  let day = now.date, minutes = now.minutes;
  if (!DPD.isWorkingDay(day)) { day = nextWorkingDay(day); minutes = 0; } // form sent the next working morning
  let d = minutes < CUTOFF_MIN ? nextWorkingDay(day) : nextWorkingDay(nextWorkingDay(day));
  while (!DPD.isPickupDay(d)) d = nextWorkingDay(d); // Dirva closed (Mondays): next day it is open
  return d;
}

const LT_DAYS = ['sekmadienis', 'pirmadienis', 'antradienis', 'trečiadienis', 'ketvirtadienis', 'penktadienis', 'šeštadienis'];
function dayText(date, lang) {
  const d = new Date(date + 'T12:00:00Z');
  if (lang === 'lt') return `${date.slice(5).replace('-', '.')} (${LT_DAYS[d.getUTCDay()]})`;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// The form's fields, filled in, for Steffen's mail. esc: the mail's HTML escaper.
function formHtml(esc, { date, parcels, ref, contactEmail }) {
  const s = DPD.sender();
  const n = Math.max(1, (parcels || []).length);
  const weight = Number(process.env.DPD_PARCEL_WEIGHT_KG || 2) * n;
  const rows = [
    ['Siuntėjo pavadinimas', 'Farmers and Company'],
    ['Kontaktinis asmuo', process.env.DPD_FRESH_CONTACT || s.contactName],
    ['Kontaktinio asmens el. paštas', contactEmail],
    ['Siuntų paėmimo adresas', `${s.street} ${s.streetNo}, ${s.postalCode} ${s.city} (Dirva)`],
    ['Mokėtojo ID', PAYER_ID],
    ['Kontaktinio asmens telefono numeris', s.phone || ''],
    ['Pakuočių skaičius (vnt.)', String(n)],
    ['Visų siunčiamų pakuočių svoris', `${weight} kg`],
    ['Pastabos', `DPD Fresh, paėmimas ${date}. Siuntos: ${(parcels || []).join(', ')}${ref ? ` (užsakymas ${ref})` : ''}`],
    ['Siuntų paėmimo diena', date],
  ];
  return `<p style="margin:0 0 8px"><strong>Order the DPD Fresh pickup for ${esc(dayText(date, 'en'))}</strong> in <a href="${FORM_URL}">DPD's Fresh form</a>. Send it before 13:00 on the working day before, or two working days before. These are the fields to copy:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:14px;border-collapse:collapse;margin:0 0 6px">${rows.map(([k, v]) =>
    `<tr><td style="padding:3px 12px 3px 0;color:#5b6b60;vertical-align:top">${esc(k)}</td><td style="padding:3px 0"><strong>${esc(v)}</strong></td></tr>`).join('')}</table>
<p style="margin:0;font-size:13px;color:#5b6b60">You get a copy of the form by mail when it has gone through. Dirva has been told to have the parcel ready on that day.</p>`;
}

module.exports = { pickupDate, dayText, formHtml, FORM_URL };
