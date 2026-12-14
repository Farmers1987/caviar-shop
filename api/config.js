const { freeFromCents, shippingFeeCents } = require('./_shared.js');

module.exports = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  // freeFromCents is 0 while the Christmas free-delivery offer runs (see _shared.js).
  res.status(200).json({ freeFromCents: freeFromCents(), shippingFeeCents: shippingFeeCents() });
};
