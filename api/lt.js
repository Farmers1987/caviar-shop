// The Lithuanian shop page at /lt (rewritten here in vercel.json). Built from index.html on the first
// request, so it always follows the English page; only texts and head tags differ.
const { lithuanian } = require('./_prerender.js');

let page = null;

module.exports = (req, res) => {
  try {
    if (!page) page = lithuanian();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400');
    res.statusCode = 200;
    res.end(req.method === 'HEAD' ? undefined : page);
  } catch (e) {
    console.error('LT page failed', e); // fall back to the English HTML; its script still shows Lithuanian on /lt
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.statusCode = 200;
    res.end(require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html')));
  }
};
