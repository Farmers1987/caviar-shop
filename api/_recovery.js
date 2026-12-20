// Abandoned checkouts. When a Stripe payment page expires unpaid (checkout.session.expired), Stripe
// keeps a recovery link that reopens the same basket for 30 days. If the customer typed their email
// on the payment page, we send them that link once (one reminder about their own basket only, no offers;
// Steffen chose this on 14 Dec 2026 instead of requiring the "send me offers" tick).
// Steffen always gets a short internal note, so he sees every lost basket.
const { CATALOG } = require('./_shared.js');
const stock = require('./_stock.js');
const M = require('./_mail.js');

async function stripe(path, key, body) {
  const r = await fetch('https://api.stripe.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body || undefined,
  });
  return { ok: r.ok, data: await r.json() };
}

// Holiday line until the New Year order deadline (Monday 28 December, 12:00 Vilnius time).
function beforeChristmasDeadline(now = new Date()) {
  const v = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Vilnius' }));
  return v.getMonth() === 11 && (v.getDate() < 28 || (v.getDate() === 28 && v.getHours() < 12));
}

const T = {
  en: {
    subject: 'Your caviar is still waiting',
    hello: 'Hello,',
    intro: (items) => `you started an order for <strong>${items}</strong> but did not finish paying. We have saved your basket, so you can complete the order in a minute:`,
    btn: 'Complete my order',
    xmas: 'Order by Monday 28 December at 12:00 and we deliver before New Year’s Eve.',
    help: 'Something did not work, or do you have a question? Just reply to this email and we will help.',
    bye: 'Best regards,<br>Farmers &amp; Company',
    why: 'You get this one email because you started an order in our shop. We will not send you any more reminders.',
  },
  lt: {
    subject: 'Jūsų ikrai vis dar laukia',
    hello: 'Sveiki,',
    intro: (items) => `pradėjote užsakymą (<strong>${items}</strong>), bet jo neapmokėjote. Jūsų krepšelį išsaugojome, todėl užsakymą galite užbaigti vos per minutę:`,
    btn: 'Užbaigti užsakymą',
    xmas: 'Užsisakykite iki gruodžio 28 d. (pirmadienio) 12 val. ir ikrus pristatysime prieš Naujųjų metų išvakares.',
    help: 'Kažkas nepavyko ar turite klausimų? Tiesiog atsakykite į šį laišką, ir mes padėsime.',
    bye: 'Pagarbiai<br>Farmers &amp; Company',
    why: 'Šį laišką gavote, nes pradėjote užsakymą mūsų parduotuvėje. Daugiau priminimų nesiųsime.',
  },
};

function itemsText(session) {
  const items = stock.decodeItems((session.metadata && session.metadata.items) || '');
  return Object.keys(items).filter((k) => CATALOG[k])
    .map((k) => `${items[k] > 1 ? items[k] + ' × ' : ''}${CATALOG[k].name}`).join(', ') || 'caviar';
}

function customerMail(lang, items, url) {
  const t = T[lang] || T.en;
  return M.shell(`<p style="margin:0 0 14px">${t.hello}</p>
<p style="margin:0 0 6px">${t.intro(M.esc(items))}</p>
${M.button(url, t.btn)}
${beforeChristmasDeadline() ? `<p style="margin:18px 0 0">${t.xmas}</p>` : ''}
<p style="margin:18px 0 0">${t.help}</p>
<p style="margin:18px 0 0">${t.bye}</p>
<p style="margin:26px 0 0;font-size:12px;color:#6b7a72">${t.why}</p>`);
}

async function handleExpired(id, key) {
  const s = await stripe(`checkout/sessions/${id}`, key);
  if (!s.ok) return { error: 'unknown_session' };
  const session = s.data;
  if (session.status !== 'expired' || session.payment_status === 'paid') return { ignored: true };
  if (session.metadata && session.metadata.recovery_done === '1') return { done: true };

  const email = session.customer_details && session.customer_details.email;
  const url = session.after_expiration && session.after_expiration.recovery && session.after_expiration.recovery.url;
  const lang = (session.metadata && session.metadata.lang) === 'lt' ? 'lt' : 'en';
  const items = itemsText(session);
  const total = M.money(session.amount_total || 0);

  await addToNewsletter(session);
  let sent = false;
  if (email && url) {
    await M.send(id + '-recovery', { to: [email], subject: T[lang].subject, html: customerMail(lang, items, url) });
    sent = true;
  }
  // Internal note: every expired payment page, so no lost basket goes unnoticed.
  const what = sent ? 'A reminder with a link back to the basket was sent to the customer.'
    : email ? 'No reminder sent: Stripe gave no link back to the basket.'
    : 'No reminder possible: the customer left before typing an email.';
  await M.send(id + '-recovery-internal', {
    to: [M.NOTIFY_TO],
    subject: `Unfinished caviar order: ${items}, ${total}`,
    html: M.shell(`<p style="margin:0 0 10px"><strong>A customer left the payment page without paying.</strong></p>
<p style="margin:0 0 6px">Basket: ${M.esc(items)} · ${total} · ${(session.metadata && session.metadata.delivery) === 'pickup' ? 'pickup at Dirva' : 'DPD delivery'} · ${lang.toUpperCase()}</p>
${email ? `<p style="margin:0 0 6px">Email: ${M.esc(email)}</p>` : ''}
<p style="margin:12px 0 0">${what}</p>`),
  });
  await stripe(`checkout/sessions/${id}`, key, new URLSearchParams({ 'metadata[recovery_done]': '1' }).toString());
  return { done: true, sent };
}

// Customers who ticked "send me offers" on the Stripe payment page join the shop newsletter
// (MailerLite form → group "Caviar B2C - private customers"), in their language. Never throws.
async function addToNewsletter(session) {
  try {
    const email = session && session.customer_details && session.customer_details.email;
    if (!email || !(session.consent && session.consent.promotions === 'opt_in')) return false;
    const lt = (session.metadata && session.metadata.lang) === 'lt';
    const account = process.env.MAILERLITE_ACCOUNT || '1613919';
    const form = lt ? (process.env.MAILERLITE_FORM_LT || '206303000706155758') : (process.env.MAILERLITE_FORM || '204643796586071132');
    const r = await fetch(`https://assets.mailerlite.com/jsonp/${account}/forms/${form}/subscribe`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ 'fields[email]': email, 'ml-submit': '1', anticsrf: 'true' }).toString(),
    });
    if (!r.ok) console.error('newsletter from checkout', r.status, (await r.text()).slice(0, 200));
    return r.ok;
  } catch (e) { console.error('newsletter from checkout failed', e.message); return false; }
}

module.exports = { handleExpired, customerMail, addToNewsletter, T };
