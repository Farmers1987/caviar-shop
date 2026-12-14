// Customer reviews of the shop's caviar.
//
// Flow: a few days after delivery (DPD) or collection (Dirva) the customer gets ONE mail with five
// stars. The link opens /review with a one-time token kept in the order's Stripe metadata. The review
// (stars per caviar, optional text and first name) waits in the admin "Reviews" tab until Steffen
// approves or rejects it. Only spam and abuse are rejected: low ratings are shown like any other.
// Approved reviews show on the product cards (from 3 reviews per caviar) and as stars for Google.
//
// Every customer is asked, whatever they rated: Google forbids asking only happy customers.
// The "share on Google" button on the thank-you page only shows when GOOGLE_REVIEW_URL is set.
//
// Storage: one JSON file in Vercel Blob holding all reviews; each change writes a new file and old
// ones are removed (same pattern as the stock), so nothing is ever served from an old cache.
const crypto = require('crypto');
const { CATALOG } = require('./_shared.js');
const stock = require('./_stock.js');
const M = require('./_mail.js');

const PREFIX = 'reviews/all-';
const MIN_SHOWN = 3; // a caviar shows its rating from this many approved reviews
const CAVIAR_NAMES = { sib5: 'Siberian 5*', sib6: 'Siberian 6*', osc5: 'Oscietra 5*', osc6: 'Oscietra 6*' };
const DAY = 86400000;

function blob() { return require('@vercel/blob'); }
function token() { return process.env.BLOB_READ_WRITE_TOKEN; }

// ---- storage ----
async function readAll() {
  const { blobs } = await blob().list({ prefix: PREFIX, token: token() });
  if (!blobs.length) return [];
  blobs.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  const r = await fetch(blobs[0].url, { cache: 'no-store' });
  if (!r.ok) throw new Error('reviews read ' + r.status);
  const d = await r.json();
  return Array.isArray(d.reviews) ? d.reviews : [];
}
async function writeAll(reviews) {
  await blob().put(PREFIX + Date.now() + '.json', JSON.stringify({ reviews }), {
    access: 'public', token: token(), addRandomSuffix: true, contentType: 'application/json',
  });
  const { blobs } = await blob().list({ prefix: PREFIX, token: token() });
  blobs.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  const old = blobs.slice(10).map((b) => b.url); // keep the last 10 versions as a history
  if (old.length) await blob().del(old, { token: token() });
}

// ---- Stripe ----
async function stripe(path, key, body) {
  const r = await fetch('https://api.stripe.com/v1/' + path, { method: body ? 'POST' : 'GET', headers: Object.assign({ Authorization: `Bearer ${key}` }, body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), body });
  const d = await r.json();
  if (!r.ok) throw new Error('stripe ' + r.status + ' ' + ((d.error && d.error.message) || ''));
  return d;
}
const setMeta = (id, key, fields) => stripe(`checkout/sessions/${id}`, key, new URLSearchParams(Object.fromEntries(Object.entries(fields).map(([k, v]) => [`metadata[${k}]`, v]))).toString());

// The caviars in an order (sib5, osc6 …), without sizes; spoons and openers are not reviewed.
function caviarsIn(session) {
  const items = stock.decodeItems(session.metadata && session.metadata.items);
  return [...new Set(Object.keys(items).filter((k) => CATALOG[k] && /^(sib|osc)\d-/.test(k)).map((k) => k.split('-')[0]))];
}
const firstName = (session) => {
  const ship = (session.collected_information && session.collected_information.shipping_details) || session.shipping_details || {};
  const n = String(ship.name || (session.customer_details && session.customer_details.name) || '').trim().split(/\s+/)[0] || '';
  return n.slice(0, 30);
};
function sameToken(want, got) {
  if (!want || !got || want.length < 20) return false;
  const a = crypto.createHash('sha256').update(String(want)).digest();
  const b = crypto.createHash('sha256').update(String(got)).digest();
  return crypto.timingSafeEqual(a, b);
}

// ---- when to ask ----
// Delivered (DPD: handed to DPD + 2 days) or collected in Dirva, then 3 days to taste it.
// Orders that arrive before Christmas are for the Christmas table, so they are asked on 27 December.
function dueAt(session) {
  const m = session.metadata || {};
  let base = null;
  if (m.delivery === 'pickup') {
    if (m.collected_at) base = Date.parse(m.collected_at);
    else if (m.in_dirva_at) base = Date.parse(m.in_dirva_at) + 2 * DAY; // collected, but not marked
  } else if (m.handed_over_at) base = Date.parse(m.handed_over_at) + 2 * DAY;
  else if (m.dpd_pickup_date) base = Date.parse(m.dpd_pickup_date + 'T12:00:00Z') + 2 * DAY;
  if (!base || Number.isNaN(base)) return null;
  let due = base + 3 * DAY;
  const d = new Date(base);
  if (d.getUTCMonth() === 11 && d.getUTCDate() <= 24) due = Math.max(due, Date.UTC(d.getUTCFullYear(), 11, 27, 8));
  return due;
}
function shouldAsk(session, now = Date.now()) {
  const m = session.metadata || {};
  if (session.payment_status !== 'paid' || !session.livemode && process.env.REVIEWS_TEST !== '1') return false;
  if (m.review_sent_at || m.review_at) return false;
  if (!(session.customer_details && session.customer_details.email)) return false;
  if (!caviarsIn(session).length) return false;
  const due = dueAt(session);
  return !!due && now >= due && now - due < 21 * DAY; // never ask about an order from long ago
}

// ---- the mail ----
const T = {
  en: {
    subject: 'How did the caviar taste?',
    hello: (n) => n ? `Hello ${n},` : 'Hello,',
    intro: (items) => `thank you for buying from Farmers &amp; Company. We would love to hear what you thought of your <strong>${items}</strong>.`,
    tap: 'Tap a star:',
    after: 'It takes 20 seconds. We read everything, praise and criticism alike.',
    bye: 'Best regards,<br>Farmers &amp; Company',
    why: 'You get this one email because you bought caviar in our shop. We will not ask again.',
    stars: ['1 star: poor', '2 stars', '3 stars', '4 stars', '5 stars: excellent'],
  },
  lt: {
    subject: 'Kaip jums patiko ikrai?',
    hello: () => 'Sveiki,', // no name: Lithuanian names need the vocative form
    intro: (items) => `dėkojame, kad pirkote iš „Farmers &amp; Company“. Labai norėtume sužinoti, kaip jums patiko <strong>${items}</strong>.`,
    tap: 'Spustelėkite žvaigždutę:',
    after: 'Tai užtruks vos 20 sekundžių. Skaitome visus atsiliepimus, tiek pagyrimus, tiek kritiką.',
    bye: 'Pagarbiai<br>Farmers &amp; Company',
    why: 'Šį laišką gavote, nes pirkote ikrų mūsų parduotuvėje. Daugiau to paties neklausime.',
    stars: ['1 žvaigždutė: prastai', '2 žvaigždutės', '3 žvaigždutės', '4 žvaigždutės', '5 žvaigždutės: puikiai'],
  },
};
function reviewUrl(id, tok, star) { return `${M.SITE}/review?o=${encodeURIComponent(id)}&t=${encodeURIComponent(tok)}${star ? '&s=' + star : ''}`; }
function askMail(lang, name, caviars, id, tok) {
  const t = T[lang] || T.en;
  const items = caviars.map((c) => 'Antonius ' + CAVIAR_NAMES[c]).join(lang === 'lt' ? ' ir ' : ' and ');
  const star = (n) => `<td style="padding:0 3px"><a href="${M.esc(reviewUrl(id, tok, n))}" title="${M.esc(t.stars[n - 1])}" style="display:inline-block;font-size:34px;line-height:40px;color:#c9a227;text-decoration:none">&#9733;</a></td>`;
  return M.shell(`<p style="margin:0 0 14px">${t.hello(M.esc(name))}</p>
<p style="margin:0 0 16px">${t.intro(M.esc(items))}</p>
<p style="margin:0 0 4px;font-weight:bold">${t.tap}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 4px"><tr>${[1, 2, 3, 4, 5].map(star).join('')}</tr></table>
<p style="margin:0 0 16px;font-size:12px;color:#6b7a72">1 = ${lang === 'lt' ? 'prastai' : 'poor'} · 5 = ${lang === 'lt' ? 'puikiai' : 'excellent'}</p>
<p style="margin:0 0 18px">${t.after}</p>
<p style="margin:0">${t.bye}</p>
<p style="margin:26px 0 0;font-size:12px;color:#6b7a72">${t.why}</p>`);
}

// Daily: ask every order that is due, once. Returns what it did (for the logs).
async function sendDue(key, now = Date.now()) {
  const since = Math.floor((now - 45 * DAY) / 1000);
  let list = [], after = null;
  for (let i = 0; i < 3; i++) {
    const q = new URLSearchParams({ limit: '100', 'created[gte]': String(since), status: 'complete' });
    if (after) q.set('starting_after', after);
    const d = await stripe('checkout/sessions?' + q.toString(), key);
    list = list.concat(d.data || []);
    if (!d.has_more || !d.data.length) break;
    after = d.data[d.data.length - 1].id;
  }
  const out = { checked: list.length, sent: [], failed: [] };
  for (const s of list.filter((x) => shouldAsk(x, now))) {
    try {
      const tok = crypto.randomBytes(18).toString('base64url');
      // Token first: if the mail then fails, the next day's run skips it rather than sending twice.
      await setMeta(s.id, key, { review_token: tok, review_sent_at: new Date(now).toISOString() });
      const lang = (s.metadata && s.metadata.lang) === 'lt' ? 'lt' : 'en';
      await M.send(s.id + '-review-ask', { to: [s.customer_details.email], subject: T[lang].subject, html: askMail(lang, firstName(s), caviarsIn(s), s.id, tok) });
      out.sent.push(s.id.slice(-8).toUpperCase());
    } catch (e) { console.error('review ask failed', s.id, e.message); out.failed.push(s.id.slice(-8).toUpperCase()); }
  }
  return out;
}

// ---- the review page ----
async function orderForReview(id, tok, key) {
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return null;
  let s;
  try { s = await stripe(`checkout/sessions/${id}`, key); }
  catch (e) { if (/stripe 404/.test(e.message)) return null; throw e; } // unknown order: same as a wrong link
  const m = s.metadata || {};
  if (s.payment_status !== 'paid' || !sameToken(m.review_token, tok)) return null;
  return {
    session: s, lang: m.lang === 'lt' ? 'lt' : 'en', done: !!m.review_at, name: firstName(s),
    caviars: caviarsIn(s).map((c) => ({ id: c, name: CAVIAR_NAMES[c] })),
    google: process.env.GOOGLE_REVIEW_URL || null,
  };
}
function cleanText(v, max) { return String(v || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max); }

async function submit(id, tok, body, key) {
  const o = await orderForReview(id, tok, key);
  if (!o) return { error: 'invalid', status: 404 };
  if (o.done) return { error: 'done', status: 409 };
  const ratings = {};
  for (const c of o.caviars) {
    const n = Number(body && body.ratings && body.ratings[c.id]);
    if (Number.isInteger(n) && n >= 1 && n <= 5) ratings[c.id] = n;
  }
  if (!Object.keys(ratings).length) return { error: 'no_rating', status: 400 };
  const review = {
    id: id.slice(-8).toUpperCase(), sid: id, at: new Date().toISOString(), lang: o.lang,
    name: cleanText(body.name, 30), text: cleanText(body.text, 1500), ratings, status: 'pending',
  };
  const all = await readAll();
  if (all.some((r) => r.sid === id)) return { error: 'done', status: 409 };
  all.unshift(review);
  await writeAll(all);
  await setMeta(id, key, { review_at: review.at });
  try {
    const stars = Object.keys(ratings).map((c) => `${CAVIAR_NAMES[c]}: ${'★'.repeat(ratings[c])}${'☆'.repeat(5 - ratings[c])}`).join('<br>');
    await M.send(id + '-review-new', { to: [M.NOTIFY_TO], subject: `New caviar review (${Math.min(...Object.values(ratings))}–${Math.max(...Object.values(ratings))} stars), order ${review.id}`,
      html: M.shell(`<p style="margin:0 0 10px"><strong>A customer reviewed order ${review.id}.</strong></p><p style="margin:0 0 10px">${stars}</p>
${review.text ? M.box('#f1eee4', M.esc(review.text).replace(/\n/g, '<br>')) : '<p style="margin:0 0 10px;color:#6b7a72">No text.</p>'}
<p style="margin:0 0 6px">Name shown: ${review.name ? M.esc(review.name) : '<em>none</em>'} · ${review.lang.toUpperCase()}</p>
${M.button(M.SITE + '/admin.html#reviews', 'Approve or reject')}`) });
  } catch (e) { console.error('review note failed', e.message); }
  return { ok: true, google: o.google };
}

// ---- public: approved reviews per caviar ----
function publicView(all) {
  const out = {};
  for (const c of Object.keys(CAVIAR_NAMES)) {
    const rs = all.filter((r) => r.status === 'approved' && r.ratings[c]);
    if (rs.length < MIN_SHOWN) continue;
    const avg = rs.reduce((a, r) => a + r.ratings[c], 0) / rs.length;
    out[c] = {
      avg: Math.round(avg * 10) / 10, count: rs.length,
      reviews: rs.slice(0, 20).map((r) => ({ name: r.name || '', rating: r.ratings[c], text: r.text || '', date: r.at.slice(0, 10), lang: r.lang })),
    };
  }
  return out;
}

module.exports = { readAll, writeAll, sendDue, shouldAsk, dueAt, askMail, orderForReview, submit, publicView, caviarsIn, CAVIAR_NAMES, T, MIN_SHOWN };
