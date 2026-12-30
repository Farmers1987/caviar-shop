// SMS to Dirva on behalf of the HUB (hub.farmersandcompany.lt): webshop orders packed at Dirva get the same
// SMS as caviar shop orders, sent with this shop's own Twilio key, which never leaves Vercel.
// POST /api/config with header x-hub-key = HUB_SHOP_KEY and body {action:"dirva-sms", text, dryRun?}.
// (Shares the config function: the plan allows 12 functions.)
const crypto = require('crypto');
const SMS = require('./_sms.js');

function keyOk(req) {
  const want = String(process.env.HUB_SHOP_KEY || '').trim();
  const got = String(req.headers['x-hub-key'] || '').trim();
  if (want.length < 20 || !got) return false;
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(want).digest(), crypto.createHash('sha256').update(got).digest());
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!keyOk(req)) return res.status(403).json({ ok: false, error: 'no access' });
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  if (b.action !== 'dirva-sms') return res.status(400).json({ ok: false, error: 'unknown action' });
  const text = String(b.text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!text) return res.status(400).json({ ok: false, error: 'no text' });
  if (!SMS.configured()) return res.status(503).json({ ok: false, error: 'SMS is not set up in the caviar shop' });
  if (b.dryRun) return res.status(200).json({ ok: true, dryRun: true, recipients: SMS.recipients().length });
  try {
    const sent = await SMS.send(text);
    console.log(`Dirva SMS from the HUB: ${sent.length} message(s)`);
    return res.status(200).json({ ok: true, sent: sent.length });
  } catch (e) {
    console.error('Dirva SMS from the HUB failed', e.message);
    return res.status(502).json({ ok: false, error: e.message });
  }
};
