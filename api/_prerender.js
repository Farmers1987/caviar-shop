// Writes the shop's texts for one language straight into index.html, so search engines (and visitors
// without JavaScript) get the right language without running the page's script. The page's own script
// still sets the same texts in the browser; this only fills the HTML it starts from.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SITE = 'https://caviar.farmersandcompany.lt';

function readIndex() { return fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'); }

// The STR dictionary (en / lt) from the page's own script.
function strings(html) {
  const start = html.indexOf('var STR = ');
  const end = html.indexOf('\n  // Product texts', start);
  if (start < 0 || end < 0) throw new Error('STR not found in index.html');
  const src = html.slice(start + 'var STR = '.length, end).trim().replace(/;$/, '');
  return vm.runInNewContext('(' + src + ')', {}, { timeout: 1000 });
}

// Christmas offer (same end as PROMO in index.html and PROMO_FREE_UNTIL in _shared.js): while it runs,
// the "promo:<key>" texts replace the normal ones, so search engines see the same offer as visitors.
const PROMO_END = Date.parse('2026-12-28T23:59:59+02:00');
const promoOn = () => Date.now() <= PROMO_END;

const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// Replace the content of every element that carries data-t="key" with the text for that key.
function fillTexts(html, dict, lang) {
  const page = (name) => '/' + name + (lang === 'lt' ? '-lt' : '') + '.html';
  const body = html.indexOf('<body');
  const script = html.indexOf('<script>', body);
  let head = html.slice(0, body), mid = html.slice(body, script), tail = html.slice(script);
  mid = mid.replace(/<(\w+)((?:\s[^>]*?)?\sdata-t="([^"]+)"[^>]*)>([\s\S]*?)<\/\1>/g, (all, tag, attrs, key, inner) => {
    const v = promoOn() && typeof dict['promo:' + key] === 'string' ? dict['promo:' + key] : dict[key];
    if (typeof v !== 'string') return all;
    return `<${tag}${attrs}>${v.replace('{terms}', page('terms')).replace('{privacy}', page('privacy'))}</${tag}>`;
  });
  return head + mid + tail;
}

// The Lithuanian page served at /lt: Lithuanian HTML, head tags and its own canonical address.
const LT_HEAD = {
  description: 'Švieži, nepasterizuoti sibirinio ir rusinio eršketo (Oscietra) ikrai nuo 45 €. Atvėsintus pristatome visoje Lietuvoje, o Vilniuje galite atsiimti nemokamai. Nemokamas pristatymas nuo 100 €.',
  promoDescription: 'Švieži, nepasterizuoti ikrai „Siberian“ ir „Oscietra“ iš „Antonius Caviar“, nuo 45 €. Užsisakykite iki gruodžio 28 d. (pirmadienio) 12 val. ir atvėsintus ikrus nemokamai pristatysime visoje Lietuvoje prieš Naujųjų metų išvakares. Vilniuje užsakymą galite atsiimti nemokamai.',
  ogTitle: 'Juodieji eršketų ikrai Naujųjų metų stalui – Antonius Caviar',
  ogDescription: 'Švieži ikrai „Siberian“ ir „Oscietra“ iš „Antonius Caviar“, nuo 45 €. Atvėsintus pristatome visoje Lietuvoje. Užsisakykite iki gruodžio 28 d.',
  ogImageAlt: 'Atidaryta „Antonius Caviar“ ikrų skardinė – juodieji eršketų ikrai Naujųjų metų stalui',
  heroAlt: 'Atidaryta Antonius Oscietra eršketų ikrų skardinė'
};

function setMeta(html, attr, name, value) {
  const re = new RegExp(`(<meta ${attr}="${name.replace(/[.:]/g, '\\$&')}" content=")[^"]*(")`);
  return html.replace(re, `$1${escAttr(value)}$2`);
}

function lithuanian(html = readIndex()) {
  const dict = strings(html);
  let s = fillTexts(html, dict.lt, 'lt');
  s = s.replace('<html lang="en">', '<html lang="lt">');
  s = s.replace(/<title>[^<]*<\/title>/, `<title>${escAttr(dict.lt.title)}</title>`);
  s = setMeta(s, 'name', 'description', promoOn() ? LT_HEAD.promoDescription : LT_HEAD.description);
  s = setMeta(s, 'property', 'og:title', LT_HEAD.ogTitle);
  s = setMeta(s, 'property', 'og:description', LT_HEAD.ogDescription);
  s = setMeta(s, 'property', 'og:image:alt', LT_HEAD.ogImageAlt);
  s = setMeta(s, 'property', 'og:url', SITE + '/lt');
  s = setMeta(s, 'property', 'og:locale', 'lt_LT');
  s = setMeta(s, 'property', 'og:locale:alternate', 'en_GB');
  s = s.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${SITE}/lt">`);
  s = s.replace('"@id":"https://caviar.farmersandcompany.lt/#webpage","url":"https://caviar.farmersandcompany.lt/","name":"Antonius Caviar for New Year’s Eve – delivered chilled in Lithuania"',
    `"@id":"${SITE}/lt#webpage","url":"${SITE}/lt","inLanguage":"lt","name":"Juodieji eršketų ikrai Naujiesiems metams – pristatymas visoje Lietuvoje"`);
  s = s.replace('alt="Open tin of Antonius Oscietra 6* sturgeon caviar"', `alt="${escAttr(LT_HEAD.heroAlt)}"`);
  s = s.replace('data-lang="en" aria-pressed="true"', 'data-lang="en" aria-pressed="false"').replace('data-lang="lt" aria-pressed="false"', 'data-lang="lt" aria-pressed="true"');
  return s;
}

// The English page as it should be in the repo: index.html with its body texts matching STR.en.
function english(html = readIndex()) { return fillTexts(html, strings(html).en, 'en'); }

module.exports = { lithuanian, english, strings };
