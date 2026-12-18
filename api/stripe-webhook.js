// Stripe calls this when a payment is completed. It sends two mails:
// an order confirmation to the customer and an order notice to Farmers & Company.
//
// The event body is not trusted. The handler only takes the session id from it and
// then reads the session back from Stripe with the secret key, so a forged request
// cannot invent an order. A flag in the session's metadata prevents double sending.
// When DPD_MODE is set, it also books the DPD shipment first (see _dpd.js).

const DPD = require('./_dpd.js');
const Fresh = require('./_fresh.js');
const Dirva = require('./_dirva.js');
const DPD_PHONE = process.env.DPD_PHONE || '8 700 55 700'; // DPD Lietuva: courier pickups and help for contract customers
const LOGO_URL =process.env.MAIL_LOGO_URL || 'https://caviar.farmersandcompany.lt/img/mail-logo.png';
const stock = require('./_stock.js');
const { CATALOG } = require('./_shared.js');
// Public address of the shop, used for links in the mails. Change when the domain moves.
const SITE = (process.env.SITE_URL || 'https://caviar-shop.vercel.app').replace(/\/$/, '');

const FROM = process.env.ORDER_FROM || 'Farmers & Company <hello@farmersandcompany.lt>';
// hello@ only sends; replies and customer questions go to Steffen.
const REPLY_TO = process.env.ORDER_REPLY_TO || 'sp@farmersandcompany.lt';
// Customers' questions about their order go to Dirva (who packs and hands over); Steffen gets a copy.
const CUSTOMER_CONTACT = process.env.CUSTOMER_CONTACT || 'dirva@bfr.lt';
const NOTIFY_TO = process.env.ORDER_NOTIFY_TO || 'sp@farmersandcompany.lt';

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents) => (cents / 100).toFixed(2).replace('.', ',') + ' €';

async function stripe(path, key, body) {
  const r = await fetch('https://api.stripe.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body || undefined,
  });
  return { ok: r.ok, data: await r.json() };
}

async function sendMail(apiKey, idempotencyKey, mail) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    // The tag lets these mails be filtered apart from other projects in the same mail account.
    // The logo is a normal image on the public site (LOGO_URL): inline "cid" images showed as broken in some mail programs.
    body: JSON.stringify(Object.assign({ tags: [{ name: 'project', value: 'caviar-shop' }] }, mail)),
  });
  if (!r.ok) throw new Error('mail ' + r.status + ' ' + (await r.text()).slice(0, 200));
}

function orderFacts(session) {
  const details = session.customer_details || {};
  const shipping = (session.collected_information && session.collected_information.shipping_details) || session.shipping_details || {};
  const a = shipping.address || details.address || {};
  const items = ((session.line_items && session.line_items.data) || []).map((li) => ({
    name: li.description, qty: li.quantity, total: li.amount_total,
  }));
  const shippingCents = (session.shipping_cost && session.shipping_cost.amount_total) ||
    (session.total_details && session.total_details.amount_shipping) || 0;
  return {
    ref: session.id.slice(-8).toUpperCase(),
    name: shipping.name || details.name || '',
    email: details.email || '',
    phone: details.phone || '',
    address: a,
    lang: session.metadata && session.metadata.lang === 'lt' ? 'lt' : 'en',
    pickup: !!(session.metadata && session.metadata.delivery === 'pickup'),
    stockItems: session.metadata && session.metadata.items,
    note: (((session.custom_fields || []).find((f) => f.key === 'delivery_note') || {}).text || {}).value || '',
    addressLines: [a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(' '), a.state, a.country].filter(Boolean),
    items, shippingCents, totalCents: session.amount_total || 0,
  };
}

const shell = (inner) => `<!doctype html><html><body style="margin:0;background:#f1eee4;font-family:Arial,Helvetica,sans-serif;color:#0e2219">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff">
<tr><td align="center" style="background:#0e2219;color:#f1eee4;padding:18px 28px;font-size:18px;letter-spacing:2px"><img src="${LOGO_URL}" width="160" height="104" alt="FARMERS &amp; COMPANY" style="display:block;border:0;width:160px;height:auto;color:#f1eee4"></td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.55">${inner}</td></tr>
</table></td></tr></table></body></html>`;

// Customer-facing texts. Danish is used only in the internal mail to us.
// The Lithuanian wording was reviewed by our marketing colleague; English follows the same structure.
const L = {
  en: {
    subject: (r) => `Your caviar order ${r} – Farmers & Company`,
    thanks: 'Thank you for your order',
    hello: (n) => `Hello ${n},`,
    received: (r) => `we have received your order and your payment. Your order number is <strong>${r}</strong>.`,
    item: 'Item', qty: 'Qty', amount: 'Amount',
    itemName: (name) => name,
    delivery: 'Delivery in Lithuania', free: 'Free', total: 'Total incl. VAT',
    hDelivery: 'Delivery',
    deliveryText: 'DPD will deliver your order within 1–2 working days. The products are kept chilled during delivery. DPD will keep you informed about your parcel by message. Orders placed at the weekend or on a Monday are sent on Tuesday.',
    parcel: 'DPD parcel number', track: 'Track your parcel',
    hAddress: 'Delivery address', country: { LT: 'Lithuania' }, note: 'Note for the courier',
    pickupRow: 'Pick-up at Dirva', hPickup: 'Pick-up',
    pickupText: (day) => `You can collect your order at Dirva, Dominikonų g. 11, Vilnius, from <strong>${day}</strong>. After that, during Dirva's opening hours: ${Dirva.REGULAR_TEXT.en}. Please bring your order number (for example this order confirmation) so the shop can check your order when you collect it.`,
    map: 'Show on map',
    storagePickup: 'Put the caviar in the fridge as soon as you get home and keep it at −3 °C to +2 °C. Do not freeze the caviar. Once a tin is opened, enjoy it within 48 hours. The best-before date is printed on each tin.',
    returnsPickup: 'The 14-day right of withdrawal does not apply to caviar. If a product is faulty, please contact us. The caviar spoon and the tin opener can be returned within 14 days of collecting them.',
    hStorage: 'Storing the caviar',
    storage: 'When the parcel arrives, put the caviar in the fridge straight away and keep it at −3 °C to +2 °C. Do not freeze the caviar. Once a tin is opened, enjoy it within 48 hours. The best-before date is printed on each tin.',
    hQuestions: 'Questions and returns',
    questions: (m) => `If you have questions about your order, reply to this email or write to ${m}.`,
    returns: 'The 14-day right of withdrawal does not apply to caviar. If a product is faulty, please contact us. The caviar spoon and the tin opener can be returned within 14 days of receiving them.',
    links: ['Withdraw from contract', 'Terms of sale', 'Privacy policy'],
    bye: 'Kind regards,', team: 'The Farmers & Company team',
    sfx: '',
  },
  lt: {
    subject: (r) => `Jūsų ikrų užsakymas ${r} – Farmers & Company`,
    thanks: 'Dėkojame už užsakymą',
    hello: () => 'Laba diena,', // no name: Lithuanian names would need the vocative case
    received: (r) => `gavome Jūsų užsakymą ir apmokėjimą. Jūsų užsakymo numeris – <strong>${r}</strong>.`,
    item: 'Prekė', qty: 'Kiekis', amount: 'Suma',
    // "Antonius Caviar Siberian 6*, 30 g" → „Antonius Caviar Siberian 6*“ ikrai, 30 g
    itemName: (name) => { const m = /^(Antonius Caviar [^,]+), (.+)$/.exec(name); return m ? `„${m[1]}“ ikrai, ${m[2]}` : name; },
    delivery: 'Pristatymas Lietuvoje', free: 'Nemokamas', total: 'Iš viso su PVM',
    hDelivery: 'Pristatymas',
    deliveryText: 'Jūsų užsakymą per 1–2 darbo dienas pristatys DPD. Pristatymo metu prekės laikomos šaltai. Apie siuntos eigą DPD Jus informuos pranešimais. Savaitgalį ar pirmadienį pateiktus užsakymus išsiunčiame antradienį.',
    parcel: 'DPD siuntos numeris', track: 'Sekti siuntą',
    hAddress: 'Pristatymo adresas', country: { LT: 'Lietuva' }, note: 'Pastaba kurjeriui',
    pickupRow: 'Atsiėmimas „Dirvoje“', hPickup: 'Atsiėmimas',
    pickupText: (day) => `Užsakymą galėsite atsiimti „Dirvoje“, Dominikonų g. 11, Vilniuje, nuo <strong>${day}</strong>. Vėliau užsakymą galėsite atsiimti „Dirvos“ darbo valandomis: ${Dirva.REGULAR_TEXT.lt}. Atvykdami turėkite užsakymo numerį (pvz., šį užsakymo patvirtinimą), kad „Dirvos“ darbuotojai galėtų patikrinti Jūsų užsakymą.`,
    map: 'Rodyti žemėlapyje',
    storagePickup: 'Grįžę namo, ikrus iš karto įdėkite į šaldytuvą ir laikykite nuo −3 °C iki +2 °C temperatūroje. Ikrų neužšaldykite. Atidarę skardinę, ikrus suvalgykite per 48 valandas. Tinkamumo vartoti terminas nurodytas ant kiekvienos skardinės.',
    returnsPickup: 'Ikrams 14 dienų sutarties atsisakymo teisė netaikoma. Jei gavote nekokybišką prekę, susisiekite su mumis. Ikrų šaukštelį ir skardinių atidarytuvą galite grąžinti per 14 dienų nuo prekės atsiėmimo.',
    hStorage: 'Ikrų laikymas',
    storage: 'Gavę siuntą, ikrus iš karto įdėkite į šaldytuvą ir laikykite nuo −3 °C iki +2 °C temperatūroje. Ikrų neužšaldykite. Atidarę skardinę, ikrus suvalgykite per 48 valandas. Tinkamumo vartoti terminas nurodytas ant kiekvienos skardinės.',
    hQuestions: 'Klausimai ir prekių grąžinimas',
    questions: (m) => `Jei turite klausimų dėl užsakymo, atsakykite į šį laišką arba parašykite ${m}.`,
    returns: 'Ikrams 14 dienų sutarties atsisakymo teisė netaikoma. Jei gavote nekokybišką prekę, susisiekite su mumis. Ikrų šaukštelį ir skardinių atidarytuvą galite grąžinti per 14 dienų nuo prekės gavimo.',
    links: ['Atsisakyti pirkimo sutarties', 'Pirkimo taisyklės', 'Privatumo politika'],
    bye: 'Pagarbiai', team: '„Farmers & Company“ komanda',
    sfx: '-lt',
  },
};

const td = 'padding:9px 0;border-bottom:1px solid #e3e0d6;vertical-align:top';
const itemRows = (o, t) =>
  `<tr><th align="left" style="padding:0 0 6px;border-bottom:1px solid #c9c4b4;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#4c5a52;font-weight:600">${t.item}</th>`
  + `<th align="center" style="padding:0 8px 6px;border-bottom:1px solid #c9c4b4;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#4c5a52;font-weight:600;width:60px">${t.qty}</th>`
  + `<th align="right" style="padding:0 0 6px;border-bottom:1px solid #c9c4b4;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#4c5a52;font-weight:600;width:90px">${t.amount}</th></tr>`
  + o.items.map((i) => `<tr><td style="${td}">${esc(t.itemName(i.name))}</td><td align="center" style="${td};padding-left:8px;padding-right:8px">${esc(i.qty)}</td><td align="right" style="${td};white-space:nowrap">${money(i.total)}</td></tr>`).join('')
  + `<tr><td colspan="2" style="${td}">${o.pickup ? t.pickupRow : t.delivery}</td><td align="right" style="${td};white-space:nowrap">${o.shippingCents ? money(o.shippingCents) : t.free}</td></tr>`
  + `<tr><td colspan="2" style="padding:11px 0"><strong>${t.total}</strong></td><td align="right" style="padding:11px 0;white-space:nowrap"><strong>${money(o.totalCents)}</strong></td></tr>`;

function addressBlock(o, t) {
  const a = o.address || {};
  const street = [a.line1, a.line2].filter(Boolean).join(', ');
  const city = [a.postal_code, a.city].filter(Boolean).join(' ') + (a.country ? ', ' + (t.country[a.country] || a.country) : '');
  return [o.name, street, city].filter(Boolean).map(esc).join('<br>');
}

function customerMail(o) {
  const t = L[o.lang] || L.en;
  const g = '#4c5a52';
  const h2 = (x) => `<h2 style="margin:26px 0 6px;font-size:17px">${x}</h2>`;
  const first = String(o.name || '').trim().split(/\s+/)[0] || '';
  const link = (path, text) => `<a href="${SITE}/${path}${t.sfx}.html" style="color:${g}">${text}</a>`;
  return shell(`<h1 style="margin:0 0 14px;font-size:24px">${t.thanks}</h1>
<p style="margin:0 0 18px">${t.hello(esc(first))}<br>${t.received(esc(o.ref))}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:15px">${itemRows(o, t)}</table>
${o.pickup ? `${h2(t.hPickup)}
<p style="margin:0 0 12px">${t.pickupText(readyText(o.lang))}</p>
<p style="margin:0 0 6px"><a href="${PICKUP_MAP}" style="display:inline-block;background:#0e2219;color:#f1eee4;text-decoration:none;padding:11px 20px;font-size:14px;font-weight:bold">${t.map}</a></p>` : `${h2(t.hDelivery)}
<p style="margin:0 0 10px">${t.deliveryText}</p>
${o.parcel ? `<p style="margin:0 0 14px">${t.parcel} – <strong>${esc(o.parcel)}</strong></p>
<p style="margin:0 0 6px"><a href="${esc(DPD.trackingUrl(o.parcel))}" style="display:inline-block;background:#0e2219;color:#f1eee4;text-decoration:none;padding:11px 20px;font-size:14px;font-weight:bold">${t.track}</a></p>` : ''}
${h2(t.hAddress)}
<p style="margin:0">${addressBlock(o, t)}</p>
${o.note ? `<p style="margin:8px 0 0">${t.note} – ${esc(o.note)}</p>` : ''}`}
${h2(t.hStorage)}
<p style="margin:0">${o.pickup ? t.storagePickup : t.storage}</p>
${h2(t.hQuestions)}
<p style="margin:0 0 10px">${t.questions(`<a href="mailto:${esc(CUSTOMER_CONTACT)}?cc=${esc(REPLY_TO)}" style="color:#0e2219">${esc(CUSTOMER_CONTACT)}</a>`)}</p>
<p style="margin:0 0 14px">${o.pickup ? t.returnsPickup : t.returns}</p>
<p style="margin:0 0 22px;font-size:13px;color:${g}">${link('withdraw', t.links[0])} · ${link('terms', t.links[1])} · ${link('privacy', t.links[2])}</p>
<p style="margin:0">${t.bye}<br>${t.team}</p>`);
}

function dpdBanner(o) {
  const box = (bg, html) => `<p style="margin:0 0 18px;padding:12px 14px;background:${bg}">${html}</p>`;
  const d = o.dpd || {};
  if (d.error) return box('#f3c9bf', `<strong>The DPD shipment could not be created automatically.</strong> Create it and book a pickup in the DPD portal today. Error: ${esc(d.error)}`);
  if (!o.parcel) return box('#f6e7b0', '<strong>Book a DPD pickup today.</strong> The customer has been promised delivery within 1–2 working days.');
  let pickup;
  if (d.pickup === 'booked') pickup = `Pickup booked for ${esc(d.plan.date)}, ${esc(d.plan.from)}–${esc(d.plan.to)}${d.pickupRef ? ` (DPD ref. ${esc(d.pickupRef)})` : ''}.`;
  else if (d.pickup === 'existing') pickup = `A pickup is already booked for ${esc(d.plan.date)}; this parcel goes with it.`;
  else if (d.pickup === 'failed') pickup = `<strong>The pickup could not be booked automatically. Dirva has been asked to call DPD (${esc(DPD_PHONE)}) and order it.</strong> Error: ${esc(d.pickupError)}`;
  else if (d.pickup === 'fresh' && d.plan) pickup = `Dirva has been told to have it ready for DPD Fresh pickup on ${esc(Fresh.dayText(d.plan.date, 'en'))}.`;
  else pickup = '<strong>No courier booked automatically: order the DPD Fresh pickup with the DPD Fresh form and tell Dirva the day.</strong>';
  const late = d.plan && !d.plan.sameDay && d.pickup !== 'off' && d.pickup !== 'fresh' ? ` The order came in after today's cut-off or on a day Dirva is closed (DPD never collects on Mondays), so it is collected on ${esc(d.plan.date)}.` : '';
  const noLabel = o.label ? '' : box('#f3c9bf', `<strong>The DPD label could not be fetched, so it is not attached (Dirva did not get it either).</strong> Download it in the admin order list and send it to Dirva, or create it in the DPD portal. Parcel ${esc(o.parcel)}.`);
  const form = d.pickup === 'fresh' && d.plan ? `<div style="margin:0 0 18px;padding:12px 14px;background:#f6e7b0">${Fresh.formHtml(esc, { date: d.plan.date, parcels: [o.parcel], ref: o.ref, contactEmail: NOTIFY_TO })}</div>` : '';
  return noLabel + box('#dff0e4', `<strong>DPD shipment created: ${esc(o.parcel)}.</strong> ${o.label ? 'The label is attached and has also gone to Dirva. ' : ''}${pickup}${late}`) + form;
}

// When a pickup order can be collected: the first day after today that Dirva is open.
const readyText = (lang) => { const r = Dirva.readyFrom(); return r ? Dirva.formatDay(r, lang) : (lang === 'lt' ? 'kitos „Dirvos“ darbo dienos' : 'the next day Dirva is open'); };

const PICKUP_MAP = 'https://www.google.com/maps/search/?api=1&query=Dominikon%C5%B3%20g.%2011%2C%2001131%20Vilnius';

// Mail to the Dirva shop, which packs DPD parcels and hands out pickup orders. Only what the shop
// needs: the tins, the customer's name and phone for pickups, the DPD label and courier time. No prices.
// Sent only when DIRVA_NOTIFY_TO is set (a comma-separated list of addresses).
const DIRVA_TO = (process.env.DIRVA_NOTIFY_TO || '').split(',').map((s) => s.trim()).filter(Boolean);

function dirvaMail(o) {
  const tins = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:16px">${o.items.map((i) =>
    `<tr><td style="padding:8px 0;border-bottom:1px solid #e3e0d6"><strong>${esc(i.qty)} ×</strong> ${esc(i.name)}</td></tr>`).join('')}</table>`;
  const link = `<p style="margin:22px 0 0"><a href="${SITE}/dirva.html" style="display:inline-block;background:#0e2219;color:#f1eee4;text-decoration:none;padding:11px 20px;font-size:14px;font-weight:bold">Open the Dirva order list</a></p>
<p style="margin:10px 0 0;font-size:13px;color:#5b6b60">Mark the order there when it is in the fridge, handed to DPD or collected. DPD problems (label, courier): call DPD on ${esc(DPD_PHONE)}${o.parcel ? ` with parcel number ${esc(o.parcel)}` : ''}. Other questions: ${esc(REPLY_TO)}</p>`;
  const warn = o.oversold ? `<p style="margin:0 0 18px;padding:12px 14px;background:#f3c9bf"><strong>Stock problem:</strong> ${esc(o.oversold)}. Steffen will contact the customer – please check what is in the fridge.</p>` : '';
  if (o.pickup) {
    return shell(`<h1 style="margin:0 0 14px;font-size:24px">Caviar order ${esc(o.ref)}: customer pickup</h1>${warn}
<p style="margin:0 0 18px;padding:12px 14px;background:#f6e7b0"><strong>Put these tins aside in the fridge</strong>, marked with order number <strong>${esc(o.ref)}</strong> and the customer's name. The customer has been told it is ready from <strong>${readyText('en')}</strong>, and will show the order number.</p>
${tins}
<h2 style="margin:24px 0 6px;font-size:17px">Customer</h2>
<p style="margin:0">${esc(o.name)}<br>Phone: ${esc(o.phone) || 'not given'}</p>${link}`);
  }
  const d = o.dpd || {};
  let courier, problem = '';
  const call = `call DPD on <strong>${esc(DPD_PHONE)}</strong>`;
  if (d.error || !o.parcel) problem = `<strong>DPD problem on order ${esc(o.ref)}: the shipment could not be created, so there is no label.</strong> Keep the tins aside in the fridge, marked ${esc(o.ref)}. Steffen has the same mail and creates the shipment in the DPD portal; if no label has come by the end of the day, ${call} and ask how to send a Fresh parcel from Farmers &amp; Company, Dominikonų g. 11, to the address below.`;
  else if (!o.label) problem = `<strong>DPD problem on order ${esc(o.ref)}: the label could not be fetched, so it is not attached.</strong> Try “Download label” in the Dirva order list in a few minutes. If it still fails, ${call} and give parcel number <strong>${esc(o.parcel)}</strong>.`;
  else if (d.pickup === 'failed') problem = `<strong>DPD problem on order ${esc(o.ref)}: the courier pickup could not be booked automatically.</strong> Please ${call} and order a courier pickup at Dominikonų g. 11 for parcel <strong>${esc(o.parcel)}</strong>. Pack the parcel as normal with the attached label and keep it in the fridge until DPD comes.`;
  if (!o.dpd) problem = ''; // DPD automation switched off: the shipment is made by hand, nothing failed
  if (!o.parcel) courier = '<strong>The DPD shipment is not ready yet.</strong> Steffen will create it and send you the label – keep the tins aside in the fridge until then.';
  else if (d.pickup === 'booked' || d.pickup === 'existing') courier = `<strong>DPD collects on ${esc(d.plan.date)}, ${esc(d.plan.from)}–${esc(d.plan.to)}.</strong> Pack the tins in a cool box with ice packs and put ${o.label ? 'the attached label' : 'the label'} on it.`;
  else if (d.pickup === 'fresh' && d.plan) courier = `<strong>Ready for DPD Fresh pickup on ${esc(Fresh.dayText(d.plan.date, 'en'))}.</strong> Pack the tins in a cool box with ice packs, put ${o.label ? 'the attached label' : 'the label'} on it and keep it in the fridge until the courier comes.`;
  else if (o.label) courier = `<strong>Pack the tins in a cool box with ice packs and put the attached label on it.</strong>${d.pickup === 'failed' ? '' : ' Keep it in the fridge until the DPD Fresh courier comes.'}`;
  else courier = '<strong>Pack the tins in a cool box with ice packs</strong> and put the label on it when you have it.';
  return shell(`<h1 style="margin:0 0 14px;font-size:24px">Caviar order ${esc(o.ref)}: pack for DPD</h1>${warn}
${problem ? `<p style="margin:0 0 18px;padding:12px 14px;background:#f3c9bf">${problem}</p>` : ''}
${problem && !o.parcel ? '' : `<p style="margin:0 0 18px;padding:12px 14px;background:#dff0e4">${courier}${o.parcel ? ` Parcel number: <strong>${esc(o.parcel)}</strong>.` : ''}</p>`}
${tins}
<h2 style="margin:24px 0 6px;font-size:17px">Goes to</h2>
<p style="margin:0">${esc(o.name)}, ${esc([o.address.postal_code, o.address.city].filter(Boolean).join(' '))}</p>${link}`);
}

function internalMail(o) {
  if (o.pickup) {
    return shell(`<h1 style="margin:0 0 14px;font-size:24px">New caviar order ${esc(o.ref)}: pickup at Dirva</h1>
${o.oversold ? `<p style="margin:0 0 18px;padding:12px 14px;background:#f3c9bf"><strong>Not enough stock:</strong> ${esc(o.oversold)}. Two customers bought the last tins at the same time. Contact the customer about delivery or a refund.</p>` : ''}
<p style="margin:0 0 18px;padding:12px 14px;background:#f6e7b0"><strong>The customer collects the order at Dirva, Dominikonų g. 11.</strong> The customer has been promised it is ready from <strong>${readyText('en')}</strong>. Bring it to Dirva and keep it chilled, marked with order number ${esc(o.ref)} and the customer's name.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:15px">${itemRows(o, L.en)}</table>
<h2 style="margin:24px 0 6px;font-size:17px">Customer${o.lang === 'lt' ? ' (ordered in Lithuanian)' : ''}</h2>
<p style="margin:0">${esc(o.name)}<br>Phone: ${esc(o.phone) || 'not given'}<br>Email: ${esc(o.email)}</p>`);
  }
  return shell(`<h1 style="margin:0 0 14px;font-size:24px">New caviar order ${esc(o.ref)}</h1>
${o.oversold ? `<p style="margin:0 0 18px;padding:12px 14px;background:#f3c9bf"><strong>Not enough stock:</strong> ${esc(o.oversold)}. Two customers bought the last tins at the same time. Contact the customer about delivery or a refund.</p>` : ''}
${dpdBanner(o)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:15px">${itemRows(o, L.en)}</table>
<h2 style="margin:24px 0 6px;font-size:17px">Recipient${o.lang === 'lt' ? ' (ordered in Lithuanian)' : ''}</h2>
<p style="margin:0">${esc(o.name)}<br>${o.addressLines.map(esc).join('<br>')}<br>Phone: ${esc(o.phone) || 'not given'}<br>Email: ${esc(o.email)}${o.note ? `<br><strong>Note for the courier: ${esc(o.note)}</strong>` : ''}</p>`);
}

// Creates the DPD shipment, label and pickup. Never throws: a DPD problem must not stop the order mails.
async function shipWithDpd(session, o, key) {
  if (o.pickup) return; // picked up at Dirva: no DPD shipment
  const m = DPD.mode();
  if (m === 'off' || !process.env.DPD_API_TOKEN) return;
  const meta = session.metadata || {};
  o.dpd = {};
  try {
    let shipmentId = meta.dpd_shipment, parcel = meta.dpd_parcel, label = null;
    if (!shipmentId) {
      const created = await DPD.createShipment(o);
      shipmentId = created.id; parcel = created.parcel; label = created.label || null;
      // Saved straight away so a retry by Stripe never creates a second shipment.
      await stripe(`checkout/sessions/${session.id}`, key, new URLSearchParams({ 'metadata[dpd_shipment]': shipmentId, 'metadata[dpd_parcel]': parcel || '' }).toString());
    }
    if (!label || !parcel) {
      try {
        const r = await DPD.ensureLabel(shipmentId);
        label = label || r.label;
        if (!parcel && r.parcel) { parcel = r.parcel; await stripe(`checkout/sessions/${session.id}`, key, new URLSearchParams({ 'metadata[dpd_parcel]': parcel }).toString()); }
      } catch (e) { console.error('DPD label failed', e.message); }
    }
    if (!parcel) throw new Error('DPD gave no parcel number for shipment ' + shipmentId);
    o.parcel = parcel;
    o.label = label;

    if (m !== 'full') {
      // DPD Fresh: no courier booked by the API (that would be an ordinary courier). Steffen sends DPD's Fresh
      // form; the earliest pickup day by DPD's rule is kept on the order and told to Dirva.
      o.dpd.plan = { date: meta.dpd_pickup_date || Fresh.pickupDate() }; o.dpd.pickup = 'fresh';
      if (!meta.dpd_pickup_date) await stripe(`checkout/sessions/${session.id}`, key, new URLSearchParams({ 'metadata[dpd_pickup_date]': o.dpd.plan.date, 'metadata[dpd_pickup_window]': 'fresh' }).toString());
      return;
    }
    const plan = await DPD.planPickup();
    o.dpd.plan = plan;
    if (meta.dpd_pickup_date) { o.dpd.pickup = 'booked'; return; }
    // One pickup per day: look for another order today that already booked it.
    const since = Math.floor(Date.now() / 1000) - 3 * 86400;
    const others = await stripe(`checkout/sessions?limit=100&created[gte]=${since}`, key);
    const taken = (others.ok && (others.data.data || []).some((x) => x.id !== session.id && x.metadata && x.metadata.dpd_pickup_date === plan.date))
      || await DPD.pickupMarked(plan.date).catch(() => false); // a B2B order may have booked it
    if (taken) { o.dpd.pickup = 'existing'; return; }
    const had = await DPD.pickupOn(plan.date).catch(() => null); // booked by hand in the DPD portal
    if (had) { o.dpd.pickup = 'existing'; o.dpd.pickupRef = had.id; await DPD.markPickup(plan.date).catch(() => {}); return; }
    try {
      const pr = await DPD.orderPickup(plan, shipmentId);
      o.dpd.pickup = 'booked'; o.dpd.pickupRef = pr.ref;
      await DPD.markPickup(plan.date).catch(() => {});
      await stripe(`checkout/sessions/${session.id}`, key, new URLSearchParams({ 'metadata[dpd_pickup_date]': plan.date }).toString());
    } catch (e) { o.dpd.pickup = 'failed'; o.dpd.pickupError = e.message.slice(0, 200); console.error('DPD pickup failed', e.message); }
  } catch (e) {
    o.dpd.error = e.message.slice(0, 200);
    console.error('DPD shipment failed', e.message);
  }
}

// Meta Conversions API: the purchase is also sent from the server (only with marketing consent), with the
// same event id as the browser pixel ("purchase-<ref>") so Meta counts it once. Never stops the order flow.
async function sendToMeta(session, o) {
  const token = process.env.META_CAPI_TOKEN, pixel = process.env.META_PIXEL_ID || '1693836615781357';
  const m = session.metadata || {};
  if (!token || m.mk !== '1') return;
  const items = stock.decodeItems(m.items);
  const ids = Object.keys(items);
  const user = {};
  if (m.fbp) user.fbp = m.fbp;
  if (m.fbc) user.fbc = m.fbc;
  if (m.ip) user.client_ip_address = m.ip;
  if (m.ua) user.client_user_agent = m.ua;
  // Better event matching: email, phone and address from the paid order, normalised and SHA-256 hashed as
  // Meta requires (only reached with marketing consent, see the check above). Meta never gets them in clear text.
  const crypto = require('crypto');
  const h = (v) => crypto.createHash('sha256').update(v).digest('hex');
  const a = o.address || {};
  const email = String(o.email || '').trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) user.em = [h(email)];
  const phone = String(o.phone || '').replace(/\D/g, '').replace(/^00/, '');
  if (phone.length >= 8) user.ph = [h(phone)];
  const zip = String(a.postal_code || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[a-z]{2}(?=\d)/, ''); // "LT-01100" -> "01100"
  if (zip) user.zp = [h(zip)];
  const city = String(a.city || '').toLowerCase().replace(/[^\p{L}]/gu, '');
  if (city) user.ct = [h(city)];
  const country = String(a.country || '').toLowerCase();
  if (/^[a-z]{2}$/.test(country)) user.country = [h(country)];
  const event = {
    event_name: 'Purchase', event_time: session.created || Math.floor(Date.now() / 1000), event_id: 'purchase-' + o.ref,
    action_source: 'website', event_source_url: SITE + '/success.html', user_data: user,
    custom_data: { currency: 'EUR', value: (session.amount_total || 0) / 100, content_type: 'product', content_ids: ids,
      contents: ids.map((k) => ({ id: k, quantity: items[k], item_price: CATALOG[k].cents / 100 })), num_items: ids.reduce((a, k) => a + items[k], 0), order_id: o.ref },
  };
  const body = { data: [event] };
  if (process.env.META_TEST_EVENT_CODE) body.test_event_code = process.env.META_TEST_EVENT_CODE;
  try {
    const r = await fetch(`https://graph.facebook.com/${process.env.META_API_VERSION || 'v23.0'}/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) console.error('Meta CAPI', r.status, (await r.text()).slice(0, 300));
  } catch (e) { console.error('Meta CAPI failed', e.message); }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  const key = process.env.STRIPE_SECRET_KEY;
  const mailKey = process.env.RESEND_API_KEY;
  // 503 makes Stripe retry later, so orders placed before the mail key is set still get their mails.
  if (!key || !mailKey) return res.status(503).json({ error: 'not_configured' });

  let event = req.body;
  if (typeof event === 'string') { try { event = JSON.parse(event); } catch (e) { event = null; } }
  const types = ['checkout.session.completed', 'checkout.session.expired'];
  if (!event || !types.includes(event.type)) return res.status(200).json({ ignored: true });
  const id = event.data && event.data.object && event.data.object.id;
  if (typeof id !== 'string' || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return res.status(400).json({ error: 'bad_session' });
  // Unpaid payment page expired: reminder to the customer (if they agreed) and a note to us. See _recovery.js.
  if (event.type === 'checkout.session.expired') {
    try { return res.status(200).json(await require('./_recovery.js').handleExpired(id, key)); }
    catch (e) { console.error('Recovery mail failed', e && e.message); return res.status(500).json({ error: 'recovery_failed' }); }
  }

  try {
    const s = await stripe(`checkout/sessions/${id}?expand[]=line_items`, key);
    if (!s.ok) return res.status(400).json({ error: 'unknown_session' });
    const session = s.data;
    if (session.payment_status !== 'paid') return res.status(200).json({ ignored: true });
    if (session.metadata && session.metadata.mails_sent === '1') return res.status(200).json({ done: true });

    const o = orderFacts(session);
    // Did two customers buy the last tins at the same time? Then tell us in the internal mail.
    try {
      const av = await stock.availability(key, { fresh: true });
      if (av && o.stockItems) {
        const mine = stock.decodeItems(o.stockItems);
        const over = Object.keys(mine).filter((k) => av.available[k] < 0).map((k) => `${CATALOG[k].name}: ${-av.available[k]} short`);
        if (over.length) o.oversold = over.join(', ');
      }
    } catch (e) { console.error('stock check after payment failed', e.message); }
    await shipWithDpd(session, o, key);
    const dd = o.dpd || {};
    // Only a real DPD problem: with DPD switched off (no o.dpd) the shipment is made by hand as before.
    const dpdProblem = !o.pickup && !!o.dpd && (dd.error || !o.parcel || !o.label || dd.pickup === 'failed');
    const flag = dpdProblem ? 'ACTION – DPD problem – ' : '';
    await sendMail(mailKey, id + '-internal', { from: FROM, to: [NOTIFY_TO], reply_to: o.email || REPLY_TO, subject: o.pickup ? `New caviar order ${o.ref}: pickup at Dirva` : dpdProblem ? `${flag}new caviar order ${o.ref}` : o.parcel ? `New caviar order ${o.ref}: label attached` : `New caviar order ${o.ref}: book a DPD pickup today`, html: internalMail(o),
      attachments: o.label ? [{ filename: `DPD-label-${o.ref}.pdf`, content: o.label }] : undefined });
    if (DIRVA_TO.length) {
      try { // a problem here must not stop the customer's confirmation
        await sendMail(mailKey, id + '-dirva', { from: FROM, to: DIRVA_TO, reply_to: REPLY_TO,
          subject: o.pickup ? `Caviar order ${o.ref}: customer pickup – put aside in the fridge` : `${flag}Caviar order ${o.ref}: pack for DPD`,
          html: dirvaMail(o), attachments: o.label ? [{ filename: `DPD-label-${o.ref}.pdf`, content: o.label }] : undefined });
      } catch (e) { console.error('Dirva mail failed', e.message); }
    }
    const SMS = require('./_sms.js');
    if (SMS.configured() && !(session.metadata && session.metadata.sms_sent)) {
      try { // never stops the mails; marked so a webhook retry does not send it twice
        console.log('Dirva SMS', JSON.stringify(await SMS.send(SMS.orderText(o))));
        await stripe(`checkout/sessions/${id}`, key, new URLSearchParams({ 'metadata[sms_sent]': '1' }).toString());
      } catch (e) { console.error('Dirva SMS failed', e.message); }
    }
    if (o.email) {
      await sendMail(mailKey, id + '-customer', { from: FROM, to: [o.email], reply_to: [CUSTOMER_CONTACT, REPLY_TO], subject: (L[o.lang] || L.en).subject(o.ref), html: customerMail(o) });
    }
    await stripe(`checkout/sessions/${id}`, key, new URLSearchParams({ 'metadata[mails_sent]': '1' }).toString());
    await sendToMeta(session, o);
    await require('./_recovery.js').addToNewsletter(session); // only if they ticked "send me offers"
    return res.status(200).json({ done: true });
  } catch (e) {
    console.error('Order mail failed', e && e.message);
    return res.status(500).json({ error: 'mail_failed' });
  }
};
