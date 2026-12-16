// Daily mail to Steffen: caviar tins that expire within 30 days, after the tins sold since the last stock
// update are taken off (oldest date first, the same way the shop does). Sent by the daily cron (09:00 Vilnius),
// once per day, and only when something is within 30 days. In Danish: it is for Steffen only.
const stock = require('./_stock.js');
const M = require('./_mail.js');
const { STOCK_ITEMS } = require('./_shared.js');

const WINDOW_DAYS = Number(process.env.EXPIRY_WINDOW_DAYS || 30);
const DAY = 86400000;

function vilniusToday(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}
const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY);
const dk = (iso) => { const [y, m, d] = iso.split('-'); return `${Number(d)}.${Number(m)}.${y}`; };
const shortName = (k) => String((STOCK_ITEMS[k] && STOCK_ITEMS[k].name) || k).replace(/^Antonius Caviar /, '');

// [{ key, name, date, qty, days }], soonest first.
async function expiring(key, now = Date.now()) {
  const av = await stock.availability(key, { fresh: true });
  if (!av) return [];
  const today = vilniusToday(now);
  const out = [];
  for (const k of Object.keys(av.batches || {})) {
    for (const b of stock.remainingBatches(av.batches[k], av.taken[k], (av.picks || {})[k])) {
      const days = daysBetween(today, b.date);
      if (b.qty > 0 && days <= WINDOW_DAYS) out.push({ key: k, name: shortName(k), date: b.date, qty: b.qty, days });
    }
  }
  return out.sort((a, b) => a.days - b.days || a.name.localeCompare(b.name));
}

function html(rows) {
  const colour = (d) => (d < 7 ? '#f3c9bf' : d <= 14 ? '#f6e7b0' : '#dff0e4');
  const when = (d) => (d < 0 ? `udløbet for ${-d} dage siden` : d === 0 ? 'udløber i dag' : d === 1 ? 'udløber i morgen' : `${d} dage tilbage`);
  const body = rows.map((r) => `<tr>
<td style="padding:8px 10px;border-bottom:1px solid #d5dacf">${M.esc(r.name)}</td>
<td style="padding:8px 10px;border-bottom:1px solid #d5dacf;text-align:right"><strong>${r.qty} stk.</strong></td>
<td style="padding:8px 10px;border-bottom:1px solid #d5dacf">${dk(r.date)}</td>
<td style="padding:8px 10px;border-bottom:1px solid #d5dacf;background:${colour(r.days)}">${when(r.days)}</td></tr>`).join('');
  const total = rows.reduce((a, r) => a + r.qty, 0);
  return M.shell(`<p style="margin:0 0 12px"><strong>Kaviar med kort holdbarhed (inden for ${WINDOW_DAYS} dage): ${total} dåser.</strong></p>
<p style="margin:0 0 14px">Tallene er efter salg siden sidste lageropdatering. Shoppen sælger ældste dato først. En kunde får dåsen 1–2 hverdage efter bestilling, så under ca. 7 dage er for kort til shoppen – tilbyd dem til restauranter eller Dirva.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:14px;margin:0 0 16px">
<tr><th align="left" style="padding:6px 10px">Vare</th><th align="right" style="padding:6px 10px">Tilbage</th><th align="left" style="padding:6px 10px">Bedst før</th><th align="left" style="padding:6px 10px"></th></tr>${body}</table>
<p style="margin:0 0 16px;font-size:13px;color:#5b6b60">Rød: under 7 dage · gul: 7–14 dage · grøn: 15–${WINDOW_DAYS} dage.</p>
${M.button(M.SITE + '/admin#stock', 'Åbn lageret')}`);
}

// Sends today's mail if anything is within the window. Returns what it did (for the logs).
async function sendDaily(key, now = Date.now()) {
  const rows = await expiring(key, now);
  if (!rows.length) return { sent: false, rows: 0 };
  const today = vilniusToday(now);
  const soon = rows.filter((r) => r.days < 7).reduce((a, r) => a + r.qty, 0);
  await M.send('expiry-' + today, {
    to: [M.NOTIFY_TO],
    subject: soon ? `Kaviar: ${soon} dåser udløber inden for 7 dage` : `Kaviar: ${rows.reduce((a, r) => a + r.qty, 0)} dåser udløber inden for ${WINDOW_DAYS} dage`,
    html: html(rows),
  });
  return { sent: true, rows: rows.length };
}

module.exports = { expiring, sendDaily, html };
