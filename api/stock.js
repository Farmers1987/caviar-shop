// Stock status for the shop page: per product "in" / "low" / "out" and how many can be ordered.
// ?format=meta returns a product feed (CSV) for the Meta catalog, with live availability.
// ?format=google returns an English product feed (TSV) for Google Merchant Center (free listings), same ids.
const stock = require('./_stock.js');
const { CATALOG, freeFromCents, shippingFeeCents } = require('./_shared.js');

const SITE = (process.env.SITE_URL || 'https://caviar.farmersandcompany.lt').replace(/\/$/, '');
const INFO = {
  sib5: { img: 'caviar_siberian_5', group: 'antonius-siberian-5', d: 'Siberian sturgeon (Acipenser baerii) caviar, 5*. Intense and complex, with spicy, woody notes, mild salt and a clean, lasting finish. Malossol, unpasteurised. Delivered chilled across Lithuania.' },
  sib6: { img: 'caviar_siberian_6', group: 'antonius-siberian-6', d: 'Siberian sturgeon (Acipenser baerii) caviar, 6*. The largest Siberian grain, from the most mature sturgeon. Intense, with spicy, woody notes. Malossol, unpasteurised. Delivered chilled across Lithuania.' },
  osc5: { img: 'caviar_oscietra_5', group: 'antonius-oscietra-5', d: 'Russian sturgeon (Acipenser gueldenstaedtii) Oscietra caviar, 5*. Creamy and buttery, with nutty notes and delicate salt. Malossol, unpasteurised. Delivered chilled across Lithuania.' },
  osc6: { img: 'caviar_oscietra_6', group: 'antonius-oscietra-6', d: 'Russian sturgeon (Acipenser gueldenstaedtii) Oscietra caviar, 6*. The largest Oscietra grain, from sturgeon raised for up to 15 years. Buttery and nutty. Malossol, unpasteurised. Delivered chilled across Lithuania.' },
  spoon: { img: 'spoon_cut', d: 'Engraved Antonius Caviar mother-of-pearl spoon for serving caviar.' },
  opener: { img: 'opener_cut', d: 'Steel key for opening Antonius Caviar tins.' },
};
// Lithuanian language feed (Meta "language and country feed", override lt_LT): same ids, LT title and description.
const LT = {
  sib5: { t: 'Ikrai „Siberian“ 5*', d: 'Sibirinio eršketo (Acipenser baerii) ikrai, 5*. Intensyvaus, sudėtingo skonio, su prieskonių ir medienos natomis, švelniai sūrūs, su švariu, ilgai išliekančiu poskoniu.' },
  sib6: { t: 'Ikrai „Siberian“ 6*', d: 'Sibirinio eršketo (Acipenser baerii) ikrai, 6*. Stambiausi šios rūšies ikreliai iš brandžiausių eršketų. Intensyvūs, su prieskonių ir medienos natomis.' },
  osc5: { t: 'Ikrai „Oscietra“ 5*', d: 'Rusinio eršketo (Acipenser gueldenstaedtii) ikrai „Oscietra“, 5*. Kreminiai ir sviestiniai, su riešutų natomis ir subtiliu sūrumu.' },
  osc6: { t: 'Ikrai „Oscietra“ 6*', d: 'Rusinio eršketo (Acipenser gueldenstaedtii) ikrai „Oscietra“, 6*. Stambiausi ikreliai iš eršketų, augintų iki 15 metų. Su sviesto ir riešutų natomis.' },
  spoon: { t: 'Perlamutrinis šaukštelis ikrams', d: 'Graviruotas „Antonius Caviar“ perlamutrinis šaukštelis ikrams patiekti.' },
  opener: { t: 'Ikrų skardinės atidarytuvas', d: 'Plieninis raktelis „Antonius Caviar“ ikrų skardinei atidaryti.' },
};
const LT_TAIL = ' Malossol, nepasterizuoti. Atvėsintus pristatome visoje Lietuvoje.';
function ltRow(id) {
  const [base, g] = id.split('-'), x = LT[base];
  if (!x) return null;
  return { title: g ? `${x.t}, ${g} g` : x.t, description: g ? x.d + LT_TAIL : x.d };
}
// Delivery price for one unit, following the shop's live rules: free during the holiday offer,
// otherwise free from the free-delivery limit and SHIPPING_FEE_CENTS below it.
function shipCents(id) {
  const free = freeFromCents(), fee = shippingFeeCents();
  if (free === 0 || CATALOG[id].cents >= free || fee === null) return 0;
  return fee;
}
const eur = (c) => (c / 100).toFixed(2) + ' EUR';
function tsv(v) { return String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' '); }
function csv(v) { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const fmt = String((req.query && req.query.format) || '');
  if (fmt === 'meta-lt') {
    const out = ['id,override,title,description'];
    for (const id of Object.keys(CATALOG)) { const r = ltRow(id); if (r) out.push([id, 'lt_LT', r.title, r.description].map(csv).join(',')); }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    return res.status(200).send(out.join('\n') + '\n');
  }
  const meta = fmt === 'meta', google = fmt === 'google';
  let av = null, degraded = false;
  try {
    const key = process.env.STRIPE_SECRET_KEY;
    av = key ? await stock.availability(key) : null;
  } catch (e) {
    console.error('stock failed', e.message);
    degraded = true; // the page still works; checkout checks again before payment
  }
  const view = stock.publicView(av);
  if (google) {
    // Google Merchant Center does not take Lithuanian as a feed language for Lithuania, so this feed is in English
    // (Google lists English for Lithuania). Same ids, prices, stock and delivery rules as the shop.
    const cols = ['id', 'title', 'description', 'link', 'image_link', 'availability', 'price', 'condition', 'brand', 'identifier_exists', 'item_group_id', 'google_product_category', 'product_type', 'shipping'];
    const rows = [cols.join('\t')];
    for (const id of Object.keys(CATALOG)) {
      const base = id.split('-')[0], info = INFO[base] || {}, acc = id === 'spoon' || id === 'opener';
      rows.push([
        id, CATALOG[id].name, info.d || CATALOG[id].name, SITE + '/?utm_source=google&utm_medium=free_listings#caviar', SITE + '/img/feed/' + info.img + '.jpg',
        view[id] && view[id].status === 'out' ? 'out_of_stock' : 'in_stock', eur(CATALOG[id].cents), 'new',
        acc ? 'Farmers & Company' : 'Antonius Caviar', 'no', info.group || '',
        acc ? 'Home & Garden > Kitchen & Dining > Tableware' : 'Food, Beverages & Tobacco > Food Items > Seafood',
        acc ? 'Caviar accessories' : 'Caviar', 'LT:::' + eur(shipCents(id)),
      ].map(tsv).join('\t'));
    }
    res.setHeader('Content-Type', 'text/tab-separated-values; charset=utf-8');
    return res.status(200).send(rows.join('\n') + '\n');
  }
  if (!meta) return res.status(200).json(degraded ? { items: view, degraded: true } : { items: view });
  const cols = ['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'brand', 'item_group_id', 'google_product_category', 'shipping'];
  const rows = [cols.join(',')];
  for (const id of Object.keys(CATALOG)) {
    const base = id.split('-')[0], info = INFO[base] || {};
    rows.push([
      id, CATALOG[id].name, info.d || CATALOG[id].name,
      view[id] && view[id].status === 'out' ? 'out of stock' : 'in stock', 'new',
      (CATALOG[id].cents / 100).toFixed(2) + ' EUR', SITE + '/#caviar', SITE + '/img/feed/' + info.img + '.jpg',
      id === 'spoon' || id === 'opener' ? 'Farmers & Company' : 'Antonius Caviar', info.group || '',
      id === 'spoon' || id === 'opener' ? 'Home & Garden > Kitchen & Dining > Tableware' : 'Food, Beverages & Tobacco > Food Items > Seafood', 'LT:::' + eur(shipCents(id)),
    ].map(csv).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  return res.status(200).send(rows.join('\n') + '\n');
};
