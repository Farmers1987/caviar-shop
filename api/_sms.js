// SMS to Dirva when an order comes in (they are not always at the computer). Twilio's REST API.
// Needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN (secret, added by Steffen) and DIRVA_SMS_TO (comma-separated
// numbers, +370…). Sender name TWILIO_FROM (max 11 letters/digits), default "FarmersCo".
// No customer name or address in the text: Dirva sees those on /dirva. Lithuanian without diacritics, so one
// message fits one SMS (160 plain characters instead of 70 with ą, č, ė…).
const SITE = process.env.SITE_URL || 'https://caviar.farmersandcompany.lt';
const DPD_PHONE = process.env.DPD_PHONE || '8 700 55 700';

// Login: a restricted API key (TWILIO_API_KEY_SID "SK…" + TWILIO_API_KEY_SECRET) is preferred over the account's
// master Auth Token; either works. TWILIO_ACCOUNT_SID ("AC…") is always needed for the address.
function login() {
  const t = (v) => String(v || '').trim();
  const k = t(process.env.TWILIO_API_KEY_SID), s = t(process.env.TWILIO_API_KEY_SECRET);
  if (k && s) return [k, s];
  if (t(process.env.TWILIO_ACCOUNT_SID) && t(process.env.TWILIO_AUTH_TOKEN)) return [t(process.env.TWILIO_ACCOUNT_SID), t(process.env.TWILIO_AUTH_TOKEN)];
  return null;
}
function configured() {
  return !!(process.env.TWILIO_ACCOUNT_SID && login() && recipients().length);
}
function recipients() {
  return String(process.env.DIRVA_SMS_TO || '').split(',').map((s) => s.replace(/[\s-]/g, '')).filter((s) => /^\+\d{8,15}$/.test(s));
}
const plain = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[„“”]/g, '"').replace(/[–—]/g, '-');

// "Antonius Caviar Siberian 5*, 50 g" -> "Siberian 5* 50g"
function shortItem(name) {
  return String(name || '').replace(/^Antonius Caviar\s+/i, '').replace(/,\s*/g, ' ').replace(/(\d+)\s*g\b/, '$1g').replace(/\s+/g, ' ').trim();
}

// o: order facts from the webhook (ref, items, pickup, dpd).
function orderText(o) {
  const items = (o.items || []).map((i) => `${shortItem(i.name)} x${i.qty}`).join(', ');
  const d = o.dpd || {};
  let how;
  if (o.pickup) how = 'Atsiims parduotuveje.';
  else if ((d.pickup === 'booked' || d.pickup === 'existing') && d.plan) how = `DPD kurjeris ${d.plan.date.slice(5).replace('-', '.')} ${d.plan.from}-${d.plan.to}.`;
  else if (d.pickup === 'failed') how = `DPD kurjerio uzsakyti nepavyko: skambinkite ${DPD_PHONE}.`;
  else if (d.pickup === 'fresh' && d.plan) how = `DPD Fresh kurjeris ${d.plan.date.slice(5).replace('-', '.')}. Paruoskite siunta, laikykite saldytuve.`;
  else how = 'DPD Fresh siunta: laikykite saldytuve, kurjerio atvykimo diena pranes Steffen.';
  return plain(`Naujas uzsakymas ${o.ref}: ${items}. ${how} ${SITE.replace(/^https?:\/\//, '')}/dirva`);
}

async function send(body, to) {
  const sid = String(process.env.TWILIO_ACCOUNT_SID || '').trim(); const [user, pass] = login();
  const from = (process.env.TWILIO_FROM || 'FarmersCo').slice(0, 11);
  const out = [];
  for (const n of to || recipients()) {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(user + ':' + pass).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: n, From: from, Body: body }).toString(),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      // On a login error, say what was used (key name start and lengths only, never the secret itself).
      const hint = r.status === 401 ? ` [user ${user.slice(0, 4)}…(${user.length} chars), secret ${pass.length} chars, account ${sid.slice(0, 6)}…]` : '';
      throw new Error(`Twilio ${r.status}: ${d.message || ''}${hint}`);
    }
    out.push({ to: n.slice(0, 6) + '…', sid: d.sid, status: d.status, segments: d.num_segments });
  }
  return out;
}

module.exports = { configured, recipients, orderText, send, shortItem };
