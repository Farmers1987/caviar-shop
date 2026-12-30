const { freeFromCents, shippingFeeCents } = require('./_shared.js');

const hubSms = require('./_hubsms.js');

module.exports = (req, res) => {
  if (req.method === 'POST') return hubSms(req, res); // the HUB's Dirva SMS (see _hubsms.js)
  res.setHeader('Cache-Control', 'no-store');
  // freeFromCents is 0 while the Christmas free-delivery offer runs (see _shared.js).
  res.status(200).json({ freeFromCents: freeFromCents(), shippingFeeCents: shippingFeeCents() });
};
